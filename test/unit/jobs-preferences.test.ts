import { describe, expect, it } from "vitest";
import { cvDisplayName, effectiveTargetTitles, pickFallbackCv } from "../../src/services/jobs/candidate";
import { locationFilter } from "../../src/services/jobs/match.service";
import { isMetroKey, jobInMetro, METROS, resolveMetros } from "../../src/services/jobs/metros";

const metro = (key: string) => resolveMetros([key])[0];
const filter = (prefs: Partial<{ countries: string[]; metros: string[]; includeRemote: boolean }>) =>
  locationFilter({ countries: [], metros: [], includeRemote: true, ...prefs });

describe("metro catalog", () => {
  it("has unique keys, a country and places for every city", () => {
    expect(new Set(METROS.map((m) => m.key)).size).toBe(METROS.length);
    for (const m of METROS) {
      expect(m.country).toMatch(/^[A-Z]{2}$/);
      expect(m.places.length).toBeGreaterThan(0);
      // Places become ILIKE patterns: no wildcards of their own.
      for (const p of m.places) expect(p).not.toMatch(/[%_]/);
    }
  });

  it("knows its keys and drops unknown ones", () => {
    expect(isMetroKey("us-houston")).toBe(true);
    expect(isMetroKey("us-atlantis")).toBe(false);
    expect(resolveMetros(["us-houston", "nope"]).map((m) => m.key)).toEqual(["us-houston"]);
  });

  it.each([
    ["Hawthorne, CA", ["US"], "us-la"],
    ["New York, NY, United States", ["US"], "us-nyc"],
    ["Palo Alto, California", ["US"], "us-sf"],
    ["The Woodlands, TX", ["US"], "us-houston"],
    ["Arlington, VA", ["US"], "us-dc"],
    ["München, Deutschland", ["DE"], "de-munich"],
    ["Dublin, Ireland", ["IE", "EU"], "ie-dublin"],
  ])("puts %s in its metro", (locationText, countryCodes, key) => {
    expect(jobInMetro({ locationText, countryCodes }, metro(key))).toBe(true);
  });

  it("keeps same-named places in other countries out", () => {
    expect(jobInMetro({ locationText: "Paris, TX", countryCodes: ["US"] }, metro("fr-paris"))).toBe(false);
    expect(jobInMetro({ locationText: "London, Ontario", countryCodes: ["CA"] }, metro("gb-london"))).toBe(false);
    expect(jobInMetro({ locationText: "Dublin, OH", countryCodes: ["US"] }, metro("ie-dublin"))).toBe(false);
  });

  it("keeps same-named places in other states out where it matters", () => {
    expect(jobInMetro({ locationText: "Portland, ME", countryCodes: ["US"] }, metro("us-portland"))).toBe(false);
    expect(jobInMetro({ locationText: "Columbus, GA", countryCodes: ["US"] }, metro("us-columbus"))).toBe(false);
    expect(jobInMetro({ locationText: "Arlington, TX", countryCodes: ["US"] }, metro("us-dc"))).toBe(false);
    expect(jobInMetro({ locationText: "Arlington, TX", countryCodes: ["US"] }, metro("us-dallas"))).toBe(true);
  });
});

describe("where matches come from", () => {
  it("is anywhere with no countries or cities", () => {
    expect(filter({}).sql).toBe("TRUE");
  });

  it("is their countries (plus jobs open anywhere) with no cities", () => {
    const sql = filter({ countries: ["US"] });
    expect(sql.sql).toContain(`j."countryCodes" &&`);
    expect(sql.sql).not.toContain("ILIKE");
    expect(sql.values).toContainEqual(["US", "WW"]);
  });

  it("is the cities, or remote in the cities' countries, with cities and remote on", () => {
    const sql = filter({ metros: ["us-houston", "us-austin"] });
    expect(sql.sql).toContain("ILIKE ANY");
    expect(sql.sql).toContain(`j."workplaceType" = 'remote'`);
    expect(sql.values).toContainEqual(["%Houston%", "%The Woodlands%", "%Sugar Land%", "%Katy, TX%", "%Pasadena, TX%", "%Pearland%"]);
    expect(sql.values).toContainEqual(["US", "WW"]);
  });

  it("uses their chosen countries for remote jobs when they have some", () => {
    const sql = filter({ metros: ["us-houston"], countries: ["CA"] });
    expect(sql.values).toContainEqual(["CA", "WW"]);
  });

  it("is only the cities with remote off", () => {
    const sql = filter({ metros: ["us-houston"], includeRemote: false });
    expect(sql.sql).toContain("ILIKE ANY");
    expect(sql.sql).not.toContain("remote");
  });

  it("ignores cities it doesn't know", () => {
    expect(filter({ metros: ["us-atlantis"] }).sql).toBe("TRUE");
  });
});

describe("the job titles matching reads", () => {
  const user = { professions: ["Aerospace Engineer"], occupationTitle: "Engineer" };

  it("falls back on onboarding until they've saved preferences", () => {
    expect(effectiveTargetTitles(null, user)).toEqual(["Aerospace Engineer"]);
    expect(effectiveTargetTitles({ targetTitles: [], preferencesSavedAt: null }, user)).toEqual(["Aerospace Engineer"]);
    expect(effectiveTargetTitles(null, { professions: [], occupationTitle: "Engineer" })).toEqual(["Engineer"]);
  });

  it("uses exactly what they saved, even no titles at all", () => {
    const savedAt = new Date();
    expect(effectiveTargetTitles({ targetTitles: [], preferencesSavedAt: savedAt }, user)).toEqual([]);
    expect(effectiveTargetTitles({ targetTitles: ["Product Manager"], preferencesSavedAt: savedAt }, user)).toEqual(["Product Manager"]);
  });
});

describe("the resume matching falls back on", () => {
  const body = { personal: { title: "Backend Engineer" }, summary: "x".repeat(200) };

  it("prefers the newest resume that wasn't tailored for one job", () => {
    const cvs = [
      { id: "tailored", content: body, jobId: "job-1" },
      { id: "general", content: body, jobId: null },
    ];
    expect(pickFallbackCv(cvs)?.id).toBe("general");
  });

  it("uses a tailored one when that's all there is, and skips empty ones", () => {
    expect(pickFallbackCv([{ id: "empty", content: {}, jobId: null }, { id: "tailored", content: body, jobId: "job-1" }])?.id).toBe("tailored");
    expect(pickFallbackCv([{ id: "empty", content: {}, jobId: null }])).toBeNull();
  });

  it("names a resume by its title, else its headline", () => {
    expect(cvDisplayName({ title: "My CV", content: body })).toBe("My CV");
    expect(cvDisplayName({ title: null, content: body })).toBe("Backend Engineer");
    expect(cvDisplayName({ title: " ", content: {} })).toBe("Untitled resume");
  });
});
