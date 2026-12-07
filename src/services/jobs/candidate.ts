import { createHash } from "node:crypto";
import { prisma } from "../../db/client";
import { cvPlainText } from "../score/score.service";
import { resolveAccess } from "../access.service";
import { profileContentToCvContent, readProfileContent } from "../profileContent.service";
import { cvLanguages, detectLanguage } from "./language";

// The candidate side of job matching: who the user is (their CV, or on Pro
// a career profile they chose) and what they want (JobPreferences), as one
// text for the embedding and the AI.

export const SENIORITY_LEVELS = ["entry", "mid", "senior", "lead", "executive"] as const;
export type Seniority = (typeof SENIORITY_LEVELS)[number];

const LEVEL_LABEL: Record<Seniority, string> = {
  entry: "Entry level / junior",
  mid: "Mid level",
  senior: "Senior",
  lead: "Lead / staff / principal",
  executive: "Director and above",
};

const CV_TEXT_CHARS = 6000;

/** Years of experience from the CV's roles: first start to last end (or now). */
export function yearsOfExperience(experience: unknown, now = new Date()): number | null {
  if (!Array.isArray(experience)) return null;
  const toTime = (value: unknown, isEnd: boolean): number | null => {
    if (typeof value !== "string" || !value.trim()) return isEnd ? null : null;
    if (/present|current|now/i.test(value)) return now.getTime();
    const m = value.match(/(\d{4})(?:-(\d{1,2}))?/);
    if (!m) return null;
    return Date.UTC(Number(m[1]), m[2] ? Number(m[2]) - 1 : isEnd ? 11 : 0, 1);
  };
  let first: number | null = null;
  let last: number | null = null;
  for (const e of experience) {
    if (!e || typeof e !== "object") continue;
    const entry = e as Record<string, unknown>;
    const start = toTime(entry.start_date, false);
    const end = toTime(entry.end_date, true) ?? start;
    if (start != null) first = first == null ? start : Math.min(first, start);
    if (end != null) last = last == null ? end : Math.max(last, end);
  }
  if (first == null || last == null || last < first) return null;
  return Math.round(((last - first) / (365.25 * 24 * 3600 * 1000)) * 10) / 10;
}

/** The user's level: what they chose, else their onboarding answer, else their CV's years. */
export function estimateSeniority(opts: { chosen?: string | null; careerStage?: string | null; years?: number | null }): Seniority | null {
  if (opts.chosen && (SENIORITY_LEVELS as readonly string[]).includes(opts.chosen)) return opts.chosen as Seniority;
  const fromStage: Record<string, Seniority> = { student: "entry", entry: "entry", mid: "mid", senior: "senior" };
  if (opts.careerStage && fromStage[opts.careerStage]) return fromStage[opts.careerStage];
  const years = opts.years;
  if (years == null) return null;
  if (years < 2) return "entry";
  if (years < 5) return "mid";
  if (years < 10) return "senior";
  return "lead";
}

/** The level a job title asks for, when it says. */
export function jobLevel(title: string): Seniority | null {
  const t = title.toLowerCase();
  if (/\b(intern|internship|graduate|trainee|apprentice|werkstudent|working student)\b/.test(t)) return "entry";
  if (/\b(chief|vp|vice president|svp|evp|head of|director)\b/.test(t)) return "executive";
  if (/\b(junior|jr\.?|entry[- ]level)\b/.test(t)) return "entry";
  if (/\b(lead|principal|staff|distinguished)\b/.test(t)) return "lead";
  if (/\b(senior|sr\.?)\b/.test(t)) return "senior";
  return null;
}

export interface CandidateProfile {
  text: string;
  /** Changes when anything matching depends on changes (CV, preferences). */
  hash: string;
  seniority: Seniority | null;
  targetTitles: string[];
  cvDocumentId: string | null;
  /** The career profile matched on instead of a CV (Pro), when there is one. */
  careerProfileId: string | null;
  /** What the matches read: a resume, a career profile, or only job titles (poor matches: worth asking for a resume). */
  basedOn: MatchingBasis;
  /** The name of the resume or profile matched on, to show the user. Null when matching on titles. */
  basedOnName: string | null;
  /** They chose a resume that has since been deleted: matching fell back, and they should choose again. */
  chosenResumeMissing: boolean;
  /** Languages they can work in (ISO 639-1): English, those their CV lists, and the one it's written in. */
  languages: string[];
}

export type MatchingBasis = "resume" | "profile" | "titles";

export function buildCandidateText(opts: { targetTitles: string[]; seniority: Seniority | null; years: number | null; cvText: string }): string {
  const lines: string[] = [];
  if (opts.targetTitles.length) lines.push(`Looking for: ${opts.targetTitles.join(", ")}`);
  if (opts.seniority) lines.push(`Level: ${LEVEL_LABEL[opts.seniority]}${opts.years != null ? ` (${opts.years} years of experience)` : ""}`);
  if (opts.cvText) lines.push("", opts.cvText.slice(0, CV_TEXT_CHARS));
  // Without a CV the AI only knows the titles: it must not credit them with
  // licences, degrees or experience the role usually implies.
  else lines.push("", "No CV yet: only the roles they want are known. Don't assume any qualification, licence, degree or experience.");
  return lines.join("\n").trim();
}

/** English always; plus the languages a CV lists and the one it's written in. */
export function candidateLanguages(listed: unknown, cvText: string): string[] {
  const langs = new Set(["en", ...cvLanguages(listed)]);
  const written = cvText ? detectLanguage(cvText) : null;
  if (written) langs.add(written);
  return [...langs].sort();
}

type MatchingCvRow = { id: string; title: string | null; content: unknown; jobId: string | null };

/** What the user calls a CV: its name, else the headline inside it. */
export function cvDisplayName(cv: { title: string | null; content: unknown }): string {
  const headline = ((cv.content ?? {}) as { personal?: { title?: unknown } }).personal?.title;
  return cv.title?.trim() || (typeof headline === "string" && headline.trim()) || "Untitled resume";
}

/**
 * The resume to fall back on when none is chosen (newest first): one with
 * content that wasn't tailored for a single job, else any with content.
 */
export function pickFallbackCv<T extends { content: unknown; jobId: string | null }>(newestFirst: T[]): T | null {
  const usable = newestFirst.filter((cv) => cvPlainText(cv.content).length > 80);
  return usable.find((cv) => !cv.jobId) ?? usable[0] ?? null;
}

/**
 * The CV matching reads: the one chosen in preferences, else a fallback.
 * `chosenMissing` says a chosen CV has been deleted (the user should pick again).
 */
async function matchingCv(userId: string, chosenId: string | null): Promise<{ cv: MatchingCvRow | null; chosenMissing: boolean }> {
  const select = { id: true, title: true, content: true, jobId: true } as const;
  if (chosenId) {
    const chosen = await prisma.cVDocument.findFirst({ where: { id: chosenId, userId }, select });
    if (chosen) return { cv: chosen, chosenMissing: false };
  }
  const recent = await prisma.cVDocument.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 20, select });
  return { cv: pickFallbackCv(recent), chosenMissing: Boolean(chosenId) };
}

/**
 * The career profile chosen for matching, as CV content: only on a paid plan
 * (it's a Pro feature) and while the profile still exists and has content.
 */
async function matchingProfile(userId: string, profileId: string | null) {
  if (!profileId) return null;
  const [profile, access] = await Promise.all([
    prisma.careerProfile.findFirst({ where: { id: profileId, userId }, select: { id: true, title: true, content: true } }),
    resolveAccess(userId),
  ]);
  if (!profile || !access?.isPaid) return null;
  const content = profileContentToCvContent(readProfileContent(profile.content));
  return cvPlainText(content).length > 80 ? { id: profile.id, title: profile.title, content } : null;
}

/**
 * The job titles matching reads. Once they've saved preferences, exactly the
 * ones they chose (removing one removes it, even the last). Before that, any
 * they have, else their onboarding professions or occupation.
 */
export function effectiveTargetTitles(
  prefs: { targetTitles: string[]; preferencesSavedAt: Date | null } | null,
  user: { professions: string[]; occupationTitle: string | null },
): string[] {
  if (prefs?.preferencesSavedAt || prefs?.targetTitles.length) return prefs.targetTitles;
  if (user.professions.length) return user.professions;
  return user.occupationTitle ? [user.occupationTitle] : [];
}

/**
 * Builds the user's candidate profile, or null when there's nothing to match
 * on yet (no CV and no target titles).
 */
export async function loadCandidate(userId: string): Promise<CandidateProfile | null> {
  const [user, prefs] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { careerStage: true, professions: true, occupationTitle: true } }),
    prisma.jobPreferences.findUnique({ where: { userId } }),
  ]);
  if (!user) return null;
  const profile = await matchingProfile(userId, prefs?.careerProfileId ?? null);
  const { cv, chosenMissing } = profile ? { cv: null, chosenMissing: false } : await matchingCv(userId, prefs?.cvDocumentId ?? null);
  const content = ((profile ?? cv)?.content ?? {}) as Record<string, unknown>;
  const targetTitles = effectiveTargetTitles(prefs, user);
  const cvText = profile || cv ? cvPlainText(content) : "";
  if (!cvText && targetTitles.length === 0) return null;

  const years = yearsOfExperience(content.experience);
  const seniority = estimateSeniority({ chosen: prefs?.seniority, careerStage: user.careerStage, years });
  const text = buildCandidateText({ targetTitles, seniority, years, cvText });
  const languages = candidateLanguages(content.languages, cvText);
  // Filters are part of the hash: changing them means a new set of matches.
  const filters = prefs
    ? [prefs.countries, prefs.workplaceTypes, prefs.employmentTypes, prefs.salaryMin, prefs.salaryCurrency, languages, prefs.metros, prefs.includeRemote]
    : [languages];
  const hash = createHash("sha256").update(JSON.stringify([text, filters])).digest("hex").slice(0, 32);
  const basedOn: MatchingBasis = profile ? "profile" : cv ? "resume" : "titles";
  const basedOnName = profile ? profile.title : cv ? cvDisplayName(cv) : null;
  return {
    text,
    hash,
    seniority,
    targetTitles,
    cvDocumentId: cv?.id ?? null,
    careerProfileId: profile?.id ?? null,
    basedOn,
    basedOnName,
    chosenResumeMissing: chosenMissing,
    languages,
  };
}
