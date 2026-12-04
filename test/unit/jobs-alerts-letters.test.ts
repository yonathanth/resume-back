import { describe, expect, it } from "vitest";
import { effectiveFrequency, isAlertDue, shortLocation } from "../../src/services/jobs/alerts.service";
import { coverLetterTells, letterProblems } from "../../src/services/jobs/cover-letter.service";
import { tidyCoverLetter } from "../../src/services/ai/openai-compatible.provider";
import { jobAlertEmail } from "../../src/services/email/templates";

const DAY = 86400_000;
const NOW = new Date("2026-12-10T12:00:00Z").getTime();

describe("job alert timing", () => {
  it("daily is Pro's; Free gets weekly; off stays off", () => {
    expect(effectiveFrequency("daily", true)).toBe("daily");
    expect(effectiveFrequency("daily", false)).toBe("weekly");
    expect(effectiveFrequency("weekly", true)).toBe("weekly");
    expect(effectiveFrequency("off", true)).toBe("off");
  });

  it("waits a day after setup for the first alert, then the period", () => {
    const created = new Date(NOW - 0.5 * DAY);
    expect(isAlertDue("weekly", null, created, NOW)).toBe(false);
    expect(isAlertDue("weekly", null, new Date(NOW - 1.1 * DAY), NOW)).toBe(true);
    expect(isAlertDue("weekly", new Date(NOW - 3 * DAY), created, NOW)).toBe(false);
    expect(isAlertDue("weekly", new Date(NOW - 7 * DAY), created, NOW)).toBe(true);
    expect(isAlertDue("daily", new Date(NOW - 1 * DAY), created, NOW)).toBe(true);
    expect(isAlertDue("off", null, new Date(0), NOW)).toBe(false);
  });

  it("shortens long location lists", () => {
    expect(shortLocation("Berlin, Germany")).toBe("Berlin, Germany");
    expect(shortLocation("London, UK · Paris, France · Berlin · Milan")).toBe("London, UK · Paris, France +2 more");
    expect(shortLocation(null)).toBeNull();
  });
});

describe("cover letter checks", () => {
  it("finds template and AI tells", () => {
    expect(coverLetterTells("I am writing to express my interest. I am passionate about APIs.")).toHaveLength(2);
    expect(coverLetterTells("I look forward to discussing this.")).toHaveLength(1);
    expect(coverLetterTells("I built the payments service in Go. I'd be glad to talk.")).toEqual([]);
  });

  it("asks for a rewrite when a draft is short or has tells", () => {
    const short = "Dear team,\n\nI built things.\n\nBest regards,\nSam";
    expect(letterProblems(short).some((n) => n.includes("words"))).toBe(true);
    const fine = `Dear team,\n\n${"I built the checkout service in Go and cut latency by a lot. ".repeat(14)}\n\nBest regards,\nSam`;
    expect(letterProblems(fine)).toEqual([]);
  });

  it("drops em dashes and exclamation marks", () => {
    expect(tidyCoverLetter("I led the move — all 12 services!\n\n\n\nBest regards,")).toBe("I led the move, all 12 services.\n\nBest regards,");
  });
});

describe("job alert email", () => {
  const base = {
    firstName: "Sam",
    moreCount: 0,
    showUpgrade: false,
    matchesUrl: "https://x.test/m",
    upgradeUrl: "https://x.test/u",
    settingsUrl: "https://x.test/s",
    unsubscribeUrl: "https://x.test/unsub",
  };

  it("escapes job text and shows only unlocked scores", () => {
    const email = jobAlertEmail({
      ...base,
      jobs: [
        { title: "<b>Engineer</b>", company: "Acme & Co", location: null, score: 82, url: "https://x.test/j/1" },
        { title: "Designer", company: "Beta", location: "Paris", score: null, url: "https://x.test/j/2" },
      ],
    });
    expect(email.subject).toBe("2 new jobs that fit you");
    expect(email.html).toContain("&lt;b&gt;Engineer&lt;/b&gt;");
    expect(email.html).toContain("Acme &amp; Co");
    expect(email.html.match(/% match/g)).toHaveLength(1);
    expect(email.text).toContain("Turn job alerts off: https://x.test/unsub");
  });

  it("one job: names it in the subject", () => {
    const email = jobAlertEmail({ ...base, jobs: [{ title: "Nurse", company: "Clinic", location: null, score: 70, url: "https://x.test/j" }] });
    expect(email.subject).toBe("1 new job that fits you: Nurse");
  });
});
