import { describe, expect, it } from "vitest";
import {
  backoffMs,
  countriesFromPath,
  daysAgo,
  normalizeWorkdayDetail,
  parseWorkdaySlug,
  salaryFromText,
  workdayJobId,
} from "../../src/services/jobs/sources/workday";

describe("Workday adapter", () => {
  it("reads a board's slug", () => {
    expect(parseWorkdaySlug("nvidia.wd5/NVIDIAExternalCareerSite")).toEqual({
      host: "nvidia.wd5.myworkdayjobs.com",
      tenant: "nvidia",
      site: "NVIDIAExternalCareerSite",
    });
    expect(parseWorkdaySlug("nvidia")).toBeNull();
    expect(parseWorkdaySlug("nvidia.wd5/")).toBeNull();
  });

  it("uses the path after /job/ as the job's id", () => {
    expect(workdayJobId("/job/Poland-Remote/Senior-Account-Manager_JR2024139")).toBe("Poland-Remote/Senior-Account-Manager_JR2024139");
  });

  it("places a job from its path when the path names a country", () => {
    expect(countriesFromPath("/job/India-Bengaluru/Engineer_JR1")).toEqual(["IN"]);
    expect(countriesFromPath("/job/Germany-Berlin/DevOps_JR2")).toEqual(["DE"]);
    expect(countriesFromPath("/job/Pittsburgh-PA/Nurse_R3")).toEqual(["US"]);
    // Nothing to go on: left to the details.
    expect(countriesFromPath("/job/Main-Campus/Nurse_R4")).toEqual([]);
    expect(countriesFromPath("garbage")).toEqual([]);
  });

  it("waits as long as Workday asks after a 429, within reason, else backs off more each time", () => {
    expect(backoffMs("20", 1)).toBe(20_000);
    expect(backoffMs("3600", 1)).toBe(300_000);
    expect(backoffMs(null, 1)).toBe(30_000);
    expect(backoffMs("soon", 2)).toBe(60_000);
  });

  it("orders by how long ago the list says a job was posted", () => {
    expect(daysAgo("Posted Today")).toBe(0);
    expect(daysAgo("Posted Yesterday")).toBe(1);
    expect(daysAgo("Posted 3 Days Ago")).toBe(3);
    expect(daysAgo("Posted 30+ Days Ago")).toBe(30);
    expect(daysAgo(undefined)).toBe(999);
  });

  describe("pay in the description", () => {
    it.each([
      ["The pay range is $85,000 - $120,000 annually.", { min: 85000, max: 120000, period: "year" }],
      ["Pay: $24.50 – $31.00 per hour", { min: 25, max: 31, period: "hour" }],
      ["Base salary $120K-$150K/yr plus bonus", { min: 120000, max: 150000, period: "year" }],
      ["Compensation: $38 to $52 hourly", { min: 38, max: 52, period: "hour" }],
      ["$6,500 - $8,000 per month", { min: 6500, max: 8000, period: "month" }],
      ["The typical pay range for this role is: $82,940.00 - $182,465.00", { min: 82940, max: 182465, period: "year" }],
      ["Pay Range: $16.00 - $24.00", { min: 16, max: 24, period: "hour" }],
    ])("%s", (text, want) => expect(salaryFromText(text)).toEqual(want));

    it("finds nothing when there is no range", () => {
      expect(salaryFromText("We offer a $500 sign-on bonus and great benefits.")).toBeNull();
      expect(salaryFromText("No pay stated.")).toBeNull();
    });
  });

  const board = parseWorkdaySlug("examplehealth.wd1/External")!;
  const detail = {
    jobPostingInfo: {
      title: "Registered Nurse - Med/Surg (Nights)",
      jobDescription: "<p>Care for patients.</p><p>Pay range: $38.00 - $56.50 per hour</p>",
      location: "Pittsburgh, PA",
      additionalLocations: ["Remote - Ohio"],
      startDate: "2026-12-01",
      timeType: "Part time",
      externalUrl: "https://examplehealth.wd1.myworkdayjobs.com/External/job/Pittsburgh-PA/RN_R123",
      jobRequisitionLocation: { country: { alpha2Code: "US" } },
      canApply: true,
      posted: true,
    },
  };

  it("builds a job from its details", () => {
    const job = normalizeWorkdayDetail(detail, board, "/job/Pittsburgh-PA/RN_R123");
    expect(job).toMatchObject({
      externalId: "Pittsburgh-PA/RN_R123",
      title: "Registered Nurse - Med/Surg (Nights)",
      employmentType: "part_time",
      workplaceType: "remote",
      locationText: "Pittsburgh, PA · Remote - Ohio",
      countryCodes: ["US"],
      salaryMin: 38,
      salaryMax: 57,
      salaryCurrency: "USD",
      salaryPeriod: "hour",
      url: detail.jobPostingInfo.externalUrl,
      applyUrl: detail.jobPostingInfo.externalUrl,
    });
    expect(job!.postedAt?.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(job!.descriptionHtml).toContain("Care for patients.");
  });

  it("only reads US pay ranges", () => {
    const de = { jobPostingInfo: { ...detail.jobPostingInfo, location: "Berlin, Germany", additionalLocations: [], jobRequisitionLocation: { country: { alpha2Code: "DE" } } } };
    expect(normalizeWorkdayDetail(de, board, "/job/Berlin/X_R1")).toMatchObject({ countryCodes: ["DE"], salaryMin: null, salaryCurrency: null });
  });

  it("skips jobs that aren't taking applications", () => {
    expect(normalizeWorkdayDetail({ jobPostingInfo: { ...detail.jobPostingInfo, canApply: false } }, board, "/job/x/y")).toBeNull();
    expect(normalizeWorkdayDetail({ jobPostingInfo: { ...detail.jobPostingInfo, posted: false } }, board, "/job/x/y")).toBeNull();
    expect(normalizeWorkdayDetail({}, board, "/job/x/y")).toBeNull();
  });
});
