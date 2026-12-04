import { describe, expect, it } from "vitest";
import { cleanDescriptionHtml, decodeEntities, htmlToText } from "../../src/services/jobs/html";
import { countriesForJob, countriesIn, isInMarket, workplaceFromText } from "../../src/services/jobs/location";
import { buildJobWhere } from "../../src/services/jobs/jobs.service";
import { normalizeAshbyJob } from "../../src/services/jobs/sources/ashby";
import { jobContentHash, normalizeEmploymentType } from "../../src/services/jobs/sources/common";
import { normalizeGreenhouseJob } from "../../src/services/jobs/sources/greenhouse";
import { normalizeLeverPosting } from "../../src/services/jobs/sources/lever";

describe("job locations", () => {
  it.each([
    ["San Francisco, CA", ["US"]],
    ["Remote (US)", ["US"]],
    ["Anywhere in Spain", ["ES"]],
    ["Remote (Anywhere in the US)", ["US"]],
    ["Anywhere in Europe", ["EU"]],
    ["Berlin, Germany", ["DE"]],
    ["London, UK", ["GB"]],
    ["Toronto, ON", ["CA"]],
    ["EMEA", ["EU"]],
    ["Remote - Worldwide", ["WW"]],
    ["Tokyo, Japan", ["JP"]],
    ["Amsterdam", ["NL"]],
    ["New Jersey", ["US"]],
    ["Paris, France", ["FR"]],
    ["Remote - DC", ["US"]],
    ["FL - Jacksonville; UT - Cottonwood Heights", ["US"]],
    ["Remote, AMER", ["US"]],
    ["Remote, APAC", ["AP"]],
    ["Shanghai", ["CN"]],
  ])("%s", (text, codes) => {
    expect(countriesIn(text).sort()).toEqual(codes);
  });

  it("does not read country names out of other words", () => {
    // "Oman" in "Woman", "Mali" in "Somalia"-like strings, etc.
    expect(countriesIn("Womanswear Buyer")).toEqual([]);
  });

  it("combines locations with codes the board gave", () => {
    expect(countriesForJob(["New York, NY", "Remote (Canada)"], ["USA", "Canada"])).toEqual(["CA", "US"]);
    expect(countriesForJob([], ["us"])).toEqual(["US"]);
  });

  it("keeps jobs in the market or unplaced, drops the rest", () => {
    expect(isInMarket(["US"])).toBe(true);
    expect(isInMarket(["JP", "DE"])).toBe(true);
    expect(isInMarket(["WW"])).toBe(true);
    expect(isInMarket([])).toBe(true);
    expect(isInMarket(["JP"])).toBe(false);
    expect(isInMarket(["SG", "IN"])).toBe(false);
  });

  it("reads remote / hybrid from free text", () => {
    expect(workplaceFromText("Remote (US)")).toBe("remote");
    expect(workplaceFromText("London (Hybrid)")).toBe("hybrid");
    expect(workplaceFromText("Paris")).toBe("unknown");
  });
});

describe("job description HTML", () => {
  it("keeps structure, drops scripts, styles and attributes", () => {
    const html = cleanDescriptionHtml(
      '<div style="color:red"><h1>About</h1><p onclick="x()">Hi <span>there</span></p><script>alert(1)</script><img src="x"><p></p><ul><li>One</li></ul><a href="javascript:alert(1)">bad</a><a href="https://ex.com">good</a></div>',
    );
    expect(html).toContain("<h2>About</h2>");
    expect(html).toContain("<p>Hi there</p>");
    expect(html).toContain("<li>One</li>");
    expect(html).toContain('<a href="https://ex.com" target="_blank" rel="noopener noreferrer nofollow">good</a>');
    expect(html).not.toMatch(/script|style|onclick|img|javascript|<p><\/p>/);
  });

  it("decodes Greenhouse's escaped HTML", () => {
    expect(decodeEntities("&lt;p&gt;R&amp;D &amp;amp; more&lt;/p&gt;")).toBe("<p>R&D &amp; more</p>");
  });

  it("gives plain text with paragraphs on their own lines", () => {
    expect(htmlToText("<p>One &amp; two</p><ul><li>A</li><li>B</li></ul>")).toBe("One & two\nA\nB");
  });
});

describe("employment types", () => {
  it.each([
    ["FullTime", "full_time"],
    ["Full-time", "full_time"],
    ["Permanent", "full_time"],
    ["Part Time", "part_time"],
    ["Intern", "internship"],
    ["Contractor", "contract"],
    ["Temporary", "temporary"],
  ])("%s", (raw, type) => expect(normalizeEmploymentType(raw)).toBe(type));

  it("falls back to the title", () => {
    expect(normalizeEmploymentType(null, "Software Engineering Intern, Summer")).toBe("internship");
    expect(normalizeEmploymentType(null, "Software Engineer")).toBeNull();
  });
});

describe("source adapters", () => {
  it("Greenhouse", () => {
    const job = normalizeGreenhouseJob({
      id: 8365363,
      title: "  Account Executive  (Hotels) ",
      absolute_url: "https://careers.example.com/positions/8365363",
      content: "&lt;p&gt;Sell things&lt;/p&gt;",
      location: { name: "Barcelona, Spain" },
      offices: [{ name: "Barcelona, Spain", location: "Barcelona, Spain" }],
      departments: [{ name: "Sales" }],
      metadata: [{ name: "Workplace Type", value: "Hybrid" }],
      first_published: "2026-11-10T04:49:33-05:00",
    });
    expect(job).toMatchObject({
      externalId: "8365363",
      title: "Account Executive (Hotels)",
      descriptionHtml: "<p>Sell things</p>",
      department: "Sales",
      workplaceType: "hybrid",
      countryCodes: ["ES"],
      applyUrl: "https://careers.example.com/positions/8365363",
    });
    expect(job.postedAt?.toISOString()).toBe("2026-11-10T09:49:33.000Z");
  });

  it("Lever", () => {
    const job = normalizeLeverPosting({
      id: "2a55d6c9",
      text: "Account Executive",
      hostedUrl: "https://jobs.lever.co/acme/2a55d6c9",
      applyUrl: "https://jobs.lever.co/acme/2a55d6c9/apply",
      createdAt: 1792767640768,
      country: "US",
      workplaceType: "hybrid",
      categories: { commitment: "Permanent", department: "Sales", location: "New York, NY", allLocations: ["New York, NY"] },
      description: "<div><p>Intro</p></div>",
      lists: [{ text: "What You'll Do", content: "<li>Sell</li>" }],
      additional: "<p>Benefits</p>",
      salaryRange: { min: 75645, max: 94556, currency: "usd", interval: "per-year-salary" },
    });
    expect(job).toMatchObject({
      externalId: "2a55d6c9",
      employmentType: "full_time",
      workplaceType: "hybrid",
      countryCodes: ["US"],
      salaryMin: 75645,
      salaryMax: 94556,
      salaryCurrency: "USD",
      salaryPeriod: "year",
      applyUrl: "https://jobs.lever.co/acme/2a55d6c9/apply",
    });
    expect(job.descriptionHtml).toBe("<p>Intro</p><h3>What You'll Do</h3><ul><li>Sell</li></ul><p>Benefits</p>");
  });

  it("Ashby", () => {
    const job = normalizeAshbyJob({
      id: "34413f8d",
      title: " Software Engineer, Security",
      department: "Engineering",
      employmentType: "FullTime",
      location: "New York, NY (HQ)",
      secondaryLocations: [{ location: "Remote (Canada)", address: { postalAddress: { addressCountry: "Canada" } } }],
      address: { postalAddress: { addressCountry: "USA" } },
      isRemote: true,
      workplaceType: "Hybrid",
      jobUrl: "https://jobs.ashbyhq.com/acme/34413f8d",
      applyUrl: "https://jobs.ashbyhq.com/acme/34413f8d/application",
      descriptionHtml: "<h1><strong>About</strong></h1>",
      publishedAt: "2026-04-07T17:12:35.753+00:00",
      compensation: {
        summaryComponents: [
          { compensationType: "EquityPercentage", interval: "NONE" },
          { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 211400, maxValue: 290600 },
        ],
      },
    });
    expect(job).toMatchObject({
      title: "Software Engineer, Security",
      employmentType: "full_time",
      workplaceType: "hybrid",
      locationText: "New York, NY (HQ) · Remote (Canada)",
      countryCodes: ["CA", "US"],
      salaryMin: 211400,
      salaryMax: 290600,
      salaryPeriod: "year",
      descriptionHtml: "<h2><strong>About</strong></h2>",
    });
  });

  it("content hash changes only with what we show", () => {
    const base = normalizeAshbyJob({ id: "1", title: "A", jobUrl: "https://x.test/1" });
    expect(jobContentHash(base)).toBe(jobContentHash({ ...base, postedAt: new Date() }));
    expect(jobContentHash(base)).not.toBe(jobContentHash({ ...base, title: "B" }));
  });
});

describe("job search filters", () => {
  it("a country also matches jobs open anywhere, and Europe-wide for European countries", () => {
    const where = buildJobWhere({ country: "de" });
    expect(JSON.stringify(where)).toContain('"hasSome":["DE","WW","EU"]');
    expect(JSON.stringify(buildJobWhere({ country: "US" }))).toContain('"hasSome":["US","WW"]');
  });

  it("only open jobs, every search word in the title or company", () => {
    const where = buildJobWhere({ q: "backend  stripe" }) as { AND: object[] };
    expect(where.AND[0]).toEqual({ closedAt: null });
    expect(where.AND).toHaveLength(3);
  });

  it("a kind of work: any of its words in the title", () => {
    const where = buildJobWhere({ category: "healthcare" }) as { AND: { OR?: { title: { contains: string } }[] }[] };
    const terms = where.AND[1].OR!.map((o) => o.title.contains);
    expect(terms).toContain("nurse");
    expect(terms).toContain("pharmac");
    expect(buildJobWhere({}) as { AND: object[] }).toEqual({ AND: [{ closedAt: null }] });
  });
});

describe("placeholder postings", () => {
  it("skips talent pools and spontaneous applications, keeps real jobs", async () => {
    const { isPlaceholderJob } = await import("../../src/services/jobs/ingest.service");
    expect(isPlaceholderJob("Spontaneous Application")).toBe(true);
    expect(isPlaceholderJob("Don't see the perfect fit yet?")).toBe(true);
    expect(isPlaceholderJob("Join our Talent Pool - Engineering")).toBe(true);
    expect(isPlaceholderJob("Initiativbewerbung (m/w/d)")).toBe(true);
    expect(isPlaceholderJob("Senior Backend Engineer")).toBe(false);
    expect(isPlaceholderJob("Talent Acquisition Partner")).toBe(false);
  });
});

describe("emoji in postings", () => {
  it("strips emoji, flags and joiners from descriptions and titles, keeps (c) (R) (TM)", async () => {
    const { tidyTitle } = await import("../../src/services/jobs/sources/common");
    const html = cleanDescriptionHtml("<h3>➡️ What you'll do</h3><ul><li>🚀 Ship things</li><li>Work with Salesforce™ and Acme®</li></ul><p>Based in 🇬🇧 London 👩🏽‍💻</p>");
    expect(html).toBe("<h3>What you'll do</h3><ul><li>Ship things</li><li>Work with Salesforce™ and Acme®</li></ul><p>Based in London </p>");
    expect(tidyTitle("🚀 Senior Engineer 💻")).toBe("Senior Engineer");
  });
});

describe("empty headings", () => {
  it("drops headings with nothing under them, keeps ones with content", () => {
    expect(cleanDescriptionHtml('<h3>Company Description</h3><img src="x"><h3>Job Description</h3><p>Build things</p><h3>Videos</h3>')).toBe(
      "<h3>Job Description</h3><p>Build things</p>",
    );
  });
});
