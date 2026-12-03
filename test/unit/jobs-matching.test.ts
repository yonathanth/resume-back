import { describe, expect, it } from "vitest";
import { buildCandidateText, estimateSeniority, jobLevel, yearsOfExperience } from "../../src/services/jobs/candidate";
import { expandCountries } from "../../src/services/jobs/jobs.service";
import { requirementsExcerpt, ruleScore, similarityToScore } from "../../src/services/jobs/match.service";
import { freeFitView } from "../../src/routes/jobs-match.routes";
import { jobEmbeddingText } from "../../src/services/jobs/embed.service";

const NOW = new Date("2026-12-01T00:00:00Z");

describe("candidate level", () => {
  it("counts years from the first start to the last end (or now)", () => {
    expect(
      yearsOfExperience(
        [
          { start_date: "2019-01", end_date: "2021-12" },
          { start_date: "2022-01", end_date: "present" },
        ],
        NOW,
      ),
    ).toBeCloseTo(7.9, 1);
    expect(yearsOfExperience([], NOW)).toBeNull();
    expect(yearsOfExperience("nonsense", NOW)).toBeNull();
  });

  it("prefers the chosen level, then the onboarding answer, then the CV's years", () => {
    expect(estimateSeniority({ chosen: "lead", careerStage: "entry", years: 1 })).toBe("lead");
    expect(estimateSeniority({ careerStage: "senior", years: 1 })).toBe("senior");
    expect(estimateSeniority({ careerStage: "career_change", years: 1 })).toBe("entry");
    expect(estimateSeniority({ years: 3 })).toBe("mid");
    expect(estimateSeniority({ years: 12 })).toBe("lead");
    expect(estimateSeniority({})).toBeNull();
  });

  it.each([
    ["Software Engineering Intern", "entry"],
    ["Junior Data Analyst", "entry"],
    ["Senior Backend Engineer", "senior"],
    ["Staff Engineer, Payments", "lead"],
    ["Director of Engineering", "executive"],
    ["Head of Growth", "executive"],
    ["Backend Engineer", null],
    ["Account Manager", null],
  ])("job title level: %s", (title, level) => expect(jobLevel(title)).toBe(level));

  it("puts what they want before the CV", () => {
    const text = buildCandidateText({ targetTitles: ["Backend Engineer"], seniority: "senior", years: 7, cvText: "EXPERIENCE\n..." });
    expect(text.split("\n").slice(0, 2)).toEqual(["Looking for: Backend Engineer", "Level: Senior (7 years of experience)"]);
  });
});

describe("match scoring", () => {
  const job = (title: string, similarity: number) => ({ title, similarity, postedAt: new Date("2026-10-01"), firstSeenAt: new Date("2026-10-01") });
  const candidate = { targetTitles: ["Backend Engineer"], seniority: "mid" as const };

  it("maps similarity onto 0-100", () => {
    expect(similarityToScore(0.5)).toBe(0);
    expect(similarityToScore(0.665)).toBeCloseTo(50);
    expect(similarityToScore(0.9)).toBe(100);
  });

  it("rewards a matching title", () => {
    expect(ruleScore(job("Backend Engineer", 0.7), candidate, NOW.getTime())).toBeGreaterThan(ruleScore(job("Data Scientist", 0.7), candidate, NOW.getTime()));
  });

  it("marks down jobs far from the candidate's level", () => {
    const right = ruleScore(job("Backend Engineer", 0.75), candidate, NOW.getTime());
    const above = ruleScore(job("Director of Backend Engineering", 0.75), candidate, NOW.getTime());
    const intern = ruleScore(job("Backend Engineering Intern", 0.75), { ...candidate, seniority: "senior" }, NOW.getTime());
    expect(above).toBeLessThan(right - 20);
    expect(intern).toBeLessThan(right - 20);
  });

  it("stays within 1-99", () => {
    expect(ruleScore(job("Backend Engineer", 0.99), candidate, NOW.getTime())).toBe(99);
    expect(ruleScore(job("Chief Pastry Officer", 0.1), candidate, NOW.getTime())).toBe(1);
  });
});

describe("job text for matching", () => {
  it("starts the excerpt at the requirements when the posting has them", () => {
    const text = "About us\nWe make things.\nRequirements:\n5 years of Go\nKubernetes";
    expect(requirementsExcerpt(text)).toBe("Requirements: · 5 years of Go · Kubernetes");
    expect(requirementsExcerpt("Just a short posting")).toBe("Just a short posting");
  });

  it("embeds the facts, then the posting", () => {
    const text = jobEmbeddingText({
      title: "Backend Engineer",
      companyName: "Acme",
      department: "Platform",
      locationText: "Berlin, Germany",
      workplaceType: "hybrid",
      employmentType: "full_time",
      descriptionHtml: "<p>Build APIs</p>",
    });
    expect(text).toBe("Backend Engineer\nAcme · Platform\nBerlin, Germany · hybrid · Full-time\n\nBuild APIs");
  });

  it("a country preference also finds jobs open anywhere or across Europe", () => {
    expect(expandCountries(["de"]).sort()).toEqual(["DE", "EU", "WW"]);
    expect(expandCountries(["US"]).sort()).toEqual(["US", "WW"]);
    expect(expandCountries(["EU"])).toContain("FR");
  });
});

describe("Free view of a fit analysis", () => {
  it("shows the verdict and strengths, and only counts the gaps and missing keywords", () => {
    const view = freeFitView({
      score: 72,
      summary: "A good fit.",
      strengths: ["Go"],
      gaps: ["Kubernetes", "On-call"],
      matchedKeywords: ["Go", "APIs", "Postgres", "gRPC"],
      missingKeywords: ["Kubernetes"],
    });
    expect(view).toMatchObject({ summary: "A good fit.", strengths: ["Go"], gaps: [], gapsCount: 2, matchedKeywordsCount: 4, missingKeywords: [], missingKeywordsCount: 1, locked: true });
    expect(view.matchedKeywords).toHaveLength(3);
  });
});

describe("candidate without a CV", () => {
  it("tells the AI that only the target roles are known", () => {
    const text = buildCandidateText({ targetTitles: ["Registered Nurse"], seniority: null, years: null, cvText: "" });
    expect(text).toContain("Looking for: Registered Nurse");
    expect(text).toContain("Don't assume any qualification");
  });
});

describe("freshness", () => {
  it("rewards new postings and marks down old ones", async () => {
    const { freshnessBonus } = await import("../../src/services/jobs/match.service");
    const at = (days: number) => ({ postedAt: new Date(NOW.getTime() - days * 86400_000), firstSeenAt: NOW });
    expect(freshnessBonus(at(2), NOW.getTime())).toBe(8);
    expect(freshnessBonus(at(14), NOW.getTime())).toBe(4);
    expect(freshnessBonus(at(30), NOW.getTime())).toBe(0);
    expect(freshnessBonus(at(50), NOW.getTime())).toBe(-6);
    // No posting date: when we first saw it.
    expect(freshnessBonus({ postedAt: null, firstSeenAt: new Date(NOW.getTime() - 86400_000) }, NOW.getTime())).toBe(8);
  });
});
