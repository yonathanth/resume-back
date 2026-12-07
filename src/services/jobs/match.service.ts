import { Prisma } from "@prisma/client";
import { prisma } from "../../db/client";
import { getAIProvider, type JobFitAnalysis } from "../ai";
import { embedTexts, toVectorLiteral } from "../ai/embeddings";
import { withAiUsageContext } from "../ai/usage";
import { jobLevel, loadCandidate, SENIORITY_LEVELS, type CandidateProfile, type MatchingBasis, type Seniority } from "./candidate";
import { htmlToText } from "./html";
import { expandCountries } from "./jobs.service";
import { metroPatterns, resolveMetros } from "./metros";

// Job matching, in three passes:
// 1. Retrieve: the open jobs nearest the candidate's vector, within their
//    filters (country, remote/hybrid/on-site, job type).
// 2. Score: similarity turned into 0-100, nudged by title and level fit.
// 3. Rank: the AI scores the top few with a one-line reason each.
// Results are stored in JobMatch; the fit analysis of one job is added when
// it's opened (analyzeFit).

const RETRIEVE = 200;
const KEEP = 100;
const AI_RANKED = 20;
const EXCERPT_CHARS = 900;
const FIT_DESCRIPTION_CHARS = 8000;
// Matches are worked out again after this long even if nothing changed (new jobs arrive).
export const MATCHES_STALE_AFTER_MS = 12 * 60 * 60_000;

export class NoCandidateProfileError extends Error {
  constructor() {
    super("Add a CV or the job titles you're after to get matches.");
  }
}

interface RetrievedJob {
  id: string;
  title: string;
  companyName: string;
  locationText: string | null;
  workplaceType: string;
  employmentType: string | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  postedAt: Date | null;
  firstSeenAt: Date;
  similarity: number;
}

// Measured on our jobs (2026-12-02): a candidate sits about 0.55 from a
// typical job and 0.70 from their top 1%; the very best matches reach ~0.75.
// This maps 0.55-0.78 onto 0-100.
const SIM_FLOOR = 0.55;
const SIM_CEIL = 0.78;
export function similarityToScore(similarity: number): number {
  return Math.max(0, Math.min(100, ((similarity - SIM_FLOOR) / (SIM_CEIL - SIM_FLOOR)) * 100));
}

const STOP_WORDS = new Set(["and", "or", "of", "the", "a", "an", "for", "in", "at", "to", "with", "senior", "junior", "lead", "sr", "jr", "i", "ii", "iii"]);
const titleWords = (title: string) =>
  title
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));

const DAY_MS = 24 * 3600_000;
// Matches only come from jobs posted this recently; when filters leave too few,
// the window widens once. Employers leave "evergreen" postings up for months
// or years (Lever's median is ~2 years): those aren't what people want first.
export const MATCH_MAX_AGE_DAYS = 60;
const MATCH_WIDER_AGE_DAYS = 180;
const MIN_RESULTS_BEFORE_WIDENING = 30;

/** Newer is better: +8 this week, +4 within 3 weeks, nothing to 45 days, -6 after. */
export function freshnessBonus(job: { postedAt: Date | null; firstSeenAt: Date }, now = Date.now()): number {
  const days = (now - (job.postedAt ?? job.firstSeenAt).getTime()) / DAY_MS;
  if (days < 7) return 8;
  if (days < 21) return 4;
  if (days < 45) return 0;
  return -6;
}

/** The rules on top of similarity: title overlap, level fit, freshness. */
export function ruleScore(
  job: { title: string; similarity: number; postedAt: Date | null; firstSeenAt: Date },
  candidate: { targetTitles: string[]; seniority: Seniority | null },
  now = Date.now(),
): number {
  let score = similarityToScore(job.similarity);

  const jobWords = new Set(titleWords(job.title));
  const overlap = Math.max(0, ...candidate.targetTitles.map((t) => {
    const words = titleWords(t);
    return words.length ? words.filter((w) => jobWords.has(w)).length / words.length : 0;
  }));
  score += overlap * 12;

  const wanted = candidate.seniority ? SENIORITY_LEVELS.indexOf(candidate.seniority) : -1;
  const level = jobLevel(job.title);
  if (wanted >= 0 && level) {
    const gap = Math.abs(SENIORITY_LEVELS.indexOf(level) - wanted);
    score -= gap >= 2 ? 25 : gap === 1 ? 8 : 0;
  }

  score += freshnessBonus(job, now);
  return Math.max(1, Math.min(99, Math.round(score)));
}

const REQUIREMENTS_HEADING =
  /(requirements|qualifications|what you('|’)ll need|what we('|’)re looking for|who you are|about you|you have|you bring|your profile|skills|experience)\s*:?\s*\n/i;

/** The part of a posting that says what it asks for, else its start. */
export function requirementsExcerpt(text: string, max = EXCERPT_CHARS): string {
  const m = REQUIREMENTS_HEADING.exec(text);
  const from = m && m.index > 0 ? m.index : 0;
  return text.slice(from, from + max).replace(/\n+/g, " · ").trim();
}

/** Whether a job's posted pay could meet the user's floor (unknown pay passes). */
function meetsSalary(job: RetrievedJob, min: number | null, currency: string | null): boolean {
  if (!min || !job.salaryMax || job.salaryPeriod !== "year") return true;
  if (currency && job.salaryCurrency && currency !== job.salaryCurrency) return true;
  return job.salaryMax >= min;
}

/** Stores the candidate's vector when its text changed since the last one. */
async function ensureCandidateEmbedding(userId: string, candidate: CandidateProfile): Promise<void> {
  const prefs = await prisma.jobPreferences.upsert({
    where: { userId },
    create: { userId },
    update: {},
    select: { profileText: true },
  });
  const has = await prisma.$queryRaw<{ has: boolean }[]>`SELECT embedding IS NOT NULL AS has FROM "JobPreferences" WHERE "userId" = ${userId}`;
  if (prefs.profileText === candidate.text && has[0]?.has) return;
  const [vector] = await embedTexts([candidate.text], "RETRIEVAL_QUERY");
  await prisma.$executeRaw`
    UPDATE "JobPreferences" SET embedding = ${toVectorLiteral(vector)}::vector, "profileText" = ${candidate.text}, "updatedAt" = now()
    WHERE "userId" = ${userId}`;
}

/**
 * Where a job must be, as SQL on "Job" j. Without cities: in their countries
 * (any, when none are chosen). With cities: in one of them, or, when they
 * keep remote on, remote and open in their countries (the cities' countries
 * when they chose none).
 */
export function locationFilter(prefs: { countries: string[]; metros: string[]; includeRemote: boolean }): Prisma.Sql {
  const metros = resolveMetros(prefs.metros);
  if (!metros.length) {
    if (!prefs.countries.length) return Prisma.sql`TRUE`;
    return Prisma.sql`j."countryCodes" && ${expandCountries(prefs.countries)}::text[]`;
  }
  const inMetro = Prisma.join(
    metros.map((m) => Prisma.sql`(j."countryCodes" && ${[m.country]}::text[] AND j."locationText" ILIKE ANY(${metroPatterns(m)}::text[]))`),
    " OR ",
  );
  if (!prefs.includeRemote) return Prisma.sql`(${inMetro})`;
  const remoteIn = expandCountries(prefs.countries.length ? prefs.countries : [...new Set(metros.map((m) => m.country))]);
  return Prisma.sql`((${inMetro}) OR (j."workplaceType" = 'remote' AND j."countryCodes" && ${remoteIn}::text[]))`;
}

async function retrieve(
  userId: string,
  prefs: { countries: string[]; metros: string[]; includeRemote: boolean; workplaceTypes: string[]; employmentTypes: string[] },
  languages: string[],
  maxAgeDays: number,
): Promise<RetrievedJob[]> {
  const since = new Date(Date.now() - maxAgeDays * DAY_MS);
  const where = locationFilter(prefs);
  // Jobs that don't say remote/hybrid/on-site are kept unless only remote is wanted.
  const workplace = prefs.workplaceTypes.length
    ? prefs.workplaceTypes.length === 1 && prefs.workplaceTypes[0] === "remote"
      ? ["remote"]
      : [...prefs.workplaceTypes, "unknown"]
    : null;
  // Jobs that don't state a type are mostly full-time.
  const employment = prefs.employmentTypes.length ? prefs.employmentTypes : null;
  const employmentAllowsUnstated = !employment || employment.includes("full_time");

  return prisma.$queryRaw<RetrievedJob[]>`
    SELECT j.id, j.title, j."companyName", j."locationText", j."workplaceType", j."employmentType",
           j."salaryMax", j."salaryCurrency", j."salaryPeriod", j."postedAt", j."firstSeenAt",
           1 - (j.embedding <=> p.embedding) AS similarity
    FROM "Job" j, "JobPreferences" p
    WHERE p."userId" = ${userId}
      AND j."closedAt" IS NULL AND j.embedding IS NOT NULL
      AND ${where}
      AND (${workplace}::text[] IS NULL OR j."workplaceType" = ANY(${workplace}::text[]))
      AND (${employment}::text[] IS NULL OR j."employmentType" = ANY(${employment}::text[])
           OR (j."employmentType" IS NULL AND ${employmentAllowsUnstated}))
      -- Only postings in a language they work in (unknown ones stay in).
      AND (j.language IS NULL OR j.language = ANY(${languages}::text[]))
      -- Recent postings only (the posting date, or when we first saw it).
      AND coalesce(j."postedAt", j."firstSeenAt") >= ${since}
    ORDER BY j.embedding <=> p.embedding
    LIMIT ${RETRIEVE}`;
}

export interface RefreshResult {
  matched: number;
  aiRanked: boolean;
}

/**
 * Works out the user's matches again and stores them. Throws
 * NoCandidateProfileError when there's nothing to match on.
 */
export async function refreshMatches(userId: string): Promise<RefreshResult> {
  const candidate = await loadCandidate(userId);
  if (!candidate) throw new NoCandidateProfileError();
  await ensureCandidateEmbedding(userId, candidate);
  const prefs = await prisma.jobPreferences.findUniqueOrThrow({ where: { userId } });

  const now = Date.now();
  let retrieved = await retrieve(userId, prefs, candidate.languages, MATCH_MAX_AGE_DAYS);
  if (retrieved.length < MIN_RESULTS_BEFORE_WIDENING) retrieved = await retrieve(userId, prefs, candidate.languages, MATCH_WIDER_AGE_DAYS);
  const scored = retrieved
    .filter((j) => meetsSalary(j, prefs.salaryMin, prefs.salaryCurrency))
    .map((j) => ({ ...j, similarity: Number(j.similarity), score: ruleScore(j, candidate, now), reason: null as string | null, rankedByAi: false }))
    .sort((a, b) => b.score - a.score)
    .slice(0, KEEP);

  // The AI ranks the top: its score counts most, the vector score keeps it steady.
  let aiRanked = false;
  const top = scored.slice(0, AI_RANKED);
  if (top.length) {
    try {
      // Descriptions only for the jobs the AI reads (they're most of the bytes).
      const descriptions = new Map(
        (await prisma.job.findMany({ where: { id: { in: top.map((j) => j.id) } }, select: { id: true, descriptionHtml: true } })).map((j) => [j.id, j.descriptionHtml]),
      );
      const ranked = await withAiUsageContext({ userId, flowType: "jobs" }, () =>
        getAIProvider().rankJobs({
          candidate: candidate.text,
          jobs: top.map((j, index) => ({
            index,
            title: j.title,
            company: j.companyName,
            location: j.locationText ?? "",
            excerpt: requirementsExcerpt(htmlToText(descriptions.get(j.id) ?? "")),
          })),
        }),
      );
      for (const r of ranked) {
        const job = top[r.index];
        job.score = Math.max(1, Math.min(99, Math.round(r.score * 0.75 + job.score * 0.25)));
        job.reason = r.reason || null;
        job.rankedByAi = true;
      }
      aiRanked = ranked.length > 0;
    } catch (err) {
      // Matches still work without the AI pass, just without reasons.
      console.warn("[jobs] AI ranking failed", err instanceof Error ? err.message : err);
    }
    scored.sort((a, b) => b.score - a.score);
  }

  const keepIds = scored.map((j) => j.id);
  const hash = candidate.hash;
  await prisma.$transaction([
    // Old matches go, unless their fit analysis (already paid for) is still about this profile.
    prisma.jobMatch.deleteMany({
      where: { userId, jobId: { notIn: keepIds }, OR: [{ analysis: { equals: Prisma.DbNull } }, { profileHash: { not: hash } }] },
    }),
    // One statement for all of them (one round trip). A job the AI didn't
    // rank this time keeps its earlier reason; a fit analysis made for
    // another version of the profile is dropped.
    prisma.$executeRaw`
      INSERT INTO "JobMatch" (id, "userId", "jobId", score, similarity, reason, "rankedByAi", "profileHash", "createdAt", "updatedAt")
      SELECT gen_random_uuid()::text, ${userId}, v.job_id, v.score, v.similarity, v.reason, v.ranked, ${hash}, now(), now()
      FROM unnest(${keepIds}::text[], ${scored.map((j) => j.score)}::int[], ${scored.map((j) => j.similarity)}::float8[],
                  ${scored.map((j) => j.reason)}::text[], ${scored.map((j) => j.rankedByAi)}::bool[]) AS v(job_id, score, similarity, reason, ranked)
      ON CONFLICT ("userId", "jobId") DO UPDATE SET
        -- A full fit analysis (made for this same profile) read the whole
        -- posting: its score stands, so the list and the job page agree.
        score = CASE WHEN "JobMatch".analysis IS NOT NULL AND "JobMatch"."profileHash" = EXCLUDED."profileHash"
                     THEN "JobMatch".score ELSE EXCLUDED.score END,
        similarity = EXCLUDED.similarity,
        reason = CASE WHEN EXCLUDED."rankedByAi" THEN EXCLUDED.reason ELSE "JobMatch".reason END,
        "rankedByAi" = "JobMatch"."rankedByAi" OR EXCLUDED."rankedByAi",
        analysis = CASE WHEN "JobMatch"."profileHash" = EXCLUDED."profileHash" THEN "JobMatch".analysis END,
        "analyzedAt" = CASE WHEN "JobMatch"."profileHash" = EXCLUDED."profileHash" THEN "JobMatch"."analyzedAt" END,
        "profileHash" = EXCLUDED."profileHash",
        "updatedAt" = now()`,
    // The first matches pin the resume they were made from, so editing
    // another CV later doesn't quietly change what matching reads.
    prisma.jobPreferences.update({
      where: { userId },
      data: {
        profileHash: hash,
        matchedAt: new Date(),
        ...(prefs.cvDocumentId === null && candidate.basedOn === "resume" ? { cvDocumentId: candidate.cvDocumentId } : {}),
      },
    }),
  ]);
  return { matched: scored.length, aiRanked };
}

export interface MatchesState {
  /** needs_profile: nothing to match on yet; stale: should be refreshed; ready: up to date. */
  status: "needs_profile" | "stale" | "ready";
  matchedAt: Date | null;
  /** What matching reads: a resume, a career profile (Pro), or only their job titles. Null with nothing to match on. */
  basedOn: MatchingBasis | null;
  /** The resume or career profile matched on, by name. Null when matching on titles or nothing. */
  source: { kind: "resume" | "profile"; id: string; name: string } | null;
  /** The resume they chose was deleted: matching uses `source` for now and they should choose again. */
  chosenResumeMissing: boolean;
}

/** Whether the stored matches are current. Cheap: no AI, no embedding. */
export async function matchesState(userId: string): Promise<MatchesState> {
  const [candidate, prefs] = await Promise.all([
    loadCandidate(userId),
    prisma.jobPreferences.findUnique({ where: { userId }, select: { profileHash: true, matchedAt: true } }),
  ]);
  if (!candidate) return { status: "needs_profile", matchedAt: prefs?.matchedAt ?? null, basedOn: null, source: null, chosenResumeMissing: false };
  const fresh = prefs?.matchedAt && prefs.profileHash === candidate.hash && Date.now() - prefs.matchedAt.getTime() < MATCHES_STALE_AFTER_MS;
  const sourceId = candidate.careerProfileId ?? candidate.cvDocumentId;
  return {
    status: fresh ? "ready" : "stale",
    matchedAt: prefs?.matchedAt ?? null,
    basedOn: candidate.basedOn,
    source: sourceId && candidate.basedOnName ? { kind: candidate.careerProfileId ? "profile" : "resume", id: sourceId, name: candidate.basedOnName } : null,
    chosenResumeMissing: candidate.chosenResumeMissing,
  };
}

const MATCH_JOB_SELECT = {
  id: true,
  title: true,
  companyName: true,
  department: true,
  employmentType: true,
  workplaceType: true,
  locationText: true,
  countryCodes: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  postedAt: true,
  firstSeenAt: true,
  closedAt: true,
  language: true,
} satisfies Prisma.JobSelect;

/** The user's stored matches, best first, open jobs only. */
export async function listMatches(userId: string, opts: { skip: number; take: number }) {
  const where = { userId, job: { closedAt: null } };
  const [matches, total] = await Promise.all([
    prisma.jobMatch.findMany({
      where,
      orderBy: [{ score: "desc" }, { similarity: "desc" }],
      skip: opts.skip,
      take: opts.take,
      select: { score: true, reason: true, rankedByAi: true, analyzedAt: true, job: { select: MATCH_JOB_SELECT } },
    }),
    prisma.jobMatch.count({ where }),
  ]);
  return { matches, total };
}

/** The user's best N open matches' job ids (what Free may see in full). */
export async function topMatchJobIds(userId: string, n: number): Promise<string[]> {
  const top = await prisma.jobMatch.findMany({
    where: { userId, job: { closedAt: null } },
    orderBy: [{ score: "desc" }, { similarity: "desc" }],
    take: n,
    select: { jobId: true },
  });
  return top.map((m) => m.jobId);
}

export interface StoredFit {
  score: number;
  analysis: JobFitAnalysis;
  analyzedAt: Date;
  /** False when the analysis was made just now (an AI call). */
  cached: boolean;
}

/** The stored fit analysis of a job for the user's current profile, if there is one. */
export async function storedFit(userId: string, jobId: string, profileHash: string): Promise<StoredFit | null> {
  const match = await prisma.jobMatch.findUnique({
    where: { userId_jobId: { userId, jobId } },
    select: { score: true, analysis: true, analyzedAt: true, profileHash: true },
  });
  if (!match?.analysis || !match.analyzedAt || match.profileHash !== profileHash) return null;
  return { score: match.score, analysis: match.analysis as unknown as JobFitAnalysis, analyzedAt: match.analyzedAt, cached: true };
}

/** Asks the AI how well one job fits the user, and stores the answer. */
export async function analyzeFit(userId: string, jobId: string, candidate: CandidateProfile): Promise<StoredFit | null> {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: { id: true, title: true, companyName: true, locationText: true, descriptionHtml: true },
  });
  if (!job) return null;
  const analysis = await withAiUsageContext({ userId, flowType: "jobs" }, () =>
    getAIProvider().analyzeJobFit({
      candidate: candidate.text,
      job: { title: job.title, company: job.companyName, location: job.locationText ?? "", description: htmlToText(job.descriptionHtml).slice(0, FIT_DESCRIPTION_CHARS) },
    }),
  );
  const analyzedAt = new Date();
  const data = { analysis: analysis as unknown as Prisma.InputJsonValue, analyzedAt, score: analysis.score, profileHash: candidate.hash };
  await prisma.jobMatch.upsert({
    where: { userId_jobId: { userId, jobId } },
    create: { userId, jobId, similarity: 0, ...data },
    update: data,
  });
  return { score: analysis.score, analysis, analyzedAt, cached: false };
}
