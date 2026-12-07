import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth.middleware";
import { sendAiRefusal, takeAiCall } from "../middleware/ai-rate-limit.middleware";
import { resolveAccess } from "../services/access.service";
import type { JobFitAnalysis } from "../services/ai";
import { EmbeddingsUnavailableError } from "../services/ai/embeddings";
import { ALERT_FREQUENCIES } from "../services/jobs/alerts.service";
import { effectiveTargetTitles, loadCandidate, SENIORITY_LEVELS } from "../services/jobs/candidate";
import { isMetroKey } from "../services/jobs/metros";
import {
  analyzeFit,
  listMatches,
  matchesState,
  NoCandidateProfileError,
  refreshMatches,
  storedFit,
  topMatchJobIds,
} from "../services/jobs/match.service";
import { cvPlainText } from "../services/score/score.service";
import { sendError } from "../utils/http-error";
import { takeRateLimit } from "../utils/rate-limit";

// Job matching for signed-in users. Free sees its top FREE_FULL_MATCHES
// matches in full (score, reason, fit analysis); the rest of the list shows
// the jobs with their scores locked. A paid plan sees everything.
export const FREE_FULL_MATCHES = 5;
// Fair use on a paid plan, on top of the general AI caps.
const FIT_ANALYSES_PER_DAY = 100;
const REFRESHES_PER_HOUR = 6;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const WORKPLACE = ["remote", "hybrid", "onsite"] as const;
const EMPLOYMENT = ["full_time", "part_time", "contract", "internship", "temporary"] as const;

const preferencesSchema = z.object({
  targetTitles: z.array(z.string().trim().min(1).max(80)).max(5).default([]),
  countries: z
    .array(z.string().regex(/^[A-Za-z]{2}$/, "countries must be 2-letter codes (or EU)").transform((c) => c.toUpperCase()))
    .max(15)
    .default([]),
  // Cities (services/jobs/metros.ts) to narrow matches to.
  metros: z.array(z.string().refine(isMetroKey, "Unknown city")).max(10).default([]),
  // With cities chosen: also match remote jobs open in their countries.
  includeRemote: z.boolean().default(true),
  workplaceTypes: z.array(z.enum(WORKPLACE)).max(3).default([]),
  employmentTypes: z.array(z.enum(EMPLOYMENT)).max(5).default([]),
  seniority: z.enum(SENIORITY_LEVELS).nullable().default(null),
  salaryMin: z.number().int().min(0).max(10_000_000).nullable().default(null),
  salaryCurrency: z
    .string()
    .regex(/^[A-Za-z]{3}$/, "salaryCurrency must be a 3-letter code")
    .transform((c) => c.toUpperCase())
    .nullable()
    .default(null),
  cvDocumentId: z.string().uuid().nullable().default(null),
  // Pro: one of their career profiles to match on instead of a CV.
  careerProfileId: z.string().uuid().nullable().default(null),
  // Daily needs Pro; a Free user who picks it gets weekly (see alerts.service).
  // Off until they choose: job alert emails are opt-in.
  alertFrequency: z.enum(ALERT_FREQUENCIES).default("off"),
});

const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(50).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(50).optional().default(20),
});

const idParamsSchema = z.object({ id: z.string().uuid() });

/** Jobs Pro: any paid plan. */
async function hasJobsPro(userId: string): Promise<boolean> {
  return Boolean((await resolveAccess(userId))?.isPaid);
}

function sendJobsProRequired(reply: FastifyReply, message: string) {
  return sendError(reply, 402, "PRO_REQUIRED", message);
}

/** What Free sees of a fit analysis: the verdict and strengths; the gaps and missing keywords only as counts. */
export function freeFitView(analysis: JobFitAnalysis) {
  return {
    summary: analysis.summary,
    strengths: analysis.strengths,
    gaps: [] as string[],
    gapsCount: analysis.gaps.length,
    matchedKeywords: analysis.matchedKeywords.slice(0, 3),
    matchedKeywordsCount: analysis.matchedKeywords.length,
    missingKeywords: [] as string[],
    missingKeywordsCount: analysis.missingKeywords.length,
    locked: true,
  };
}

function fullFitView(analysis: JobFitAnalysis) {
  return {
    ...analysis,
    gapsCount: analysis.gaps.length,
    matchedKeywordsCount: analysis.matchedKeywords.length,
    missingKeywordsCount: analysis.missingKeywords.length,
    locked: false,
  };
}

export async function jobsMatchRoutes(app: FastifyInstance) {
  app.get("/api/v1/jobs/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.userId;
    const [prefs, user, cvs, profiles, state] = await Promise.all([
      prisma.jobPreferences.findUnique({
        where: { userId },
        select: {
          targetTitles: true,
          countries: true,
          metros: true,
          includeRemote: true,
          workplaceTypes: true,
          employmentTypes: true,
          seniority: true,
          salaryMin: true,
          salaryCurrency: true,
          cvDocumentId: true,
          careerProfileId: true,
          alertFrequency: true,
          preferencesSavedAt: true,
        },
      }),
      prisma.user.findUnique({ where: { id: userId }, select: { professions: true, occupationTitle: true } }),
      prisma.cVDocument.findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        take: 20,
        select: { id: true, title: true, content: true, jobId: true, updatedAt: true },
      }),
      // Career profiles they can match on (Pro); listed on every plan so Free sees what Pro adds.
      prisma.careerProfile.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 20, select: { id: true, title: true, updatedAt: true } }),
      matchesState(userId),
    ]);
    const defaults = preferencesSchema.parse({});
    const { preferencesSavedAt, ...preferences } = prefs ?? { ...defaults, preferencesSavedAt: null };
    return reply.send({
      data: {
        preferences,
        // Pre-fills the titles field until they've saved preferences. After
        // that their titles are what they chose: removing the last one must
        // not bring their onboarding professions back.
        suggestedTitles: preferencesSavedAt || !user ? [] : effectiveTargetTitles(null, user),
        // CVs matching can read; the most recent one with content is used when none is chosen.
        cvs: cvs
          .filter((cv) => cvPlainText(cv.content).length > 80)
          .map((cv) => {
            const personal = ((cv.content ?? {}) as { personal?: { title?: unknown } }).personal;
            return {
              id: cv.id,
              title: cv.title,
              headline: typeof personal?.title === "string" ? personal.title : null,
              // Tailored for one listed job: a poor choice to match every job on.
              tailored: cv.jobId !== null,
              updatedAt: cv.updatedAt,
            };
          }),
        careerProfiles: profiles,
        matches: state,
      },
      error: null,
    });
  });

  app.put("/api/v1/jobs/preferences", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = preferencesSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid preferences");
    }
    const data = { ...parsed.data, targetTitles: [...new Set(parsed.data.targetTitles)], countries: [...new Set(parsed.data.countries)], metros: [...new Set(parsed.data.metros)] };
    if (data.cvDocumentId) {
      const owned = await prisma.cVDocument.findFirst({ where: { id: data.cvDocumentId, userId: request.userId }, select: { id: true } });
      if (!owned) return sendError(reply, 404, "NOT_FOUND", "CV not found");
    }
    if (data.careerProfileId) {
      const owned = await prisma.careerProfile.findFirst({ where: { id: data.careerProfileId, userId: request.userId }, select: { id: true } });
      if (!owned) return sendError(reply, 404, "NOT_FOUND", "Career profile not found");
      if (!(await hasJobsPro(request.userId))) return sendJobsProRequired(reply, "Matching on a career profile is part of Pro.");
    }
    const saved = { ...data, preferencesSavedAt: new Date() };
    await prisma.jobPreferences.upsert({ where: { userId: request.userId }, create: { userId: request.userId, ...saved }, update: saved });
    return reply.send({ data: { preferences: data, matches: await matchesState(request.userId) }, error: null });
  });

  // Works the matches out again: an embedding, a database search and one AI call.
  app.post("/api/v1/jobs/matches/refresh", { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.userId;
    const limited = await takeRateLimit([`jobs-refresh:${userId}`], [{ ms: HOUR_MS, max: REFRESHES_PER_HOUR }]);
    if (!limited.ok) {
      reply.header("Retry-After", String(limited.retryAfterSeconds));
      return sendError(reply, 429, "RATE_LIMITED", "Your matches were just updated. Try again a little later.");
    }
    const ai = await takeAiCall(userId, "job_rank");
    if (!ai.ok) return sendAiRefusal(reply, ai);
    try {
      const result = await refreshMatches(userId);
      return reply.send({ data: { ...result, matches: await matchesState(userId) }, error: null });
    } catch (err) {
      if (err instanceof NoCandidateProfileError) return sendError(reply, 409, "NEEDS_PROFILE", err.message);
      if (err instanceof EmbeddingsUnavailableError) return sendError(reply, 503, "MATCHING_UNAVAILABLE", "Job matching isn't available right now.");
      throw err;
    }
  });

  app.get("/api/v1/jobs/matches", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = pageSchema.safeParse(request.query);
    if (!parsed.success) return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid query");
    const { page, pageSize } = parsed.data;
    const userId = request.userId;
    const [state, pro, { matches, total }] = await Promise.all([
      matchesState(userId),
      hasJobsPro(userId),
      listMatches(userId, { skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    const firstRank = (page - 1) * pageSize;
    return reply.send({
      data: {
        ...state,
        plan: pro ? "pro" : "free",
        freeLimit: FREE_FULL_MATCHES,
        total,
        page,
        pageSize,
        items: matches.map((m, i) => {
          const locked = !pro && firstRank + i >= FREE_FULL_MATCHES;
          return { job: m.job, score: locked ? null : m.score, reason: locked ? null : m.reason, analyzed: !locked && Boolean(m.analyzedAt), locked };
        }),
      },
      error: null,
    });
  });

  // How well one job fits: stored once worked out, so opening it again is free.
  app.get("/api/v1/jobs/:id/fit", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    const userId = request.userId;
    const jobId = params.data.id;

    const candidate = await loadCandidate(userId);
    if (!candidate) return sendError(reply, 409, "NEEDS_PROFILE", new NoCandidateProfileError().message);
    const pro = await hasJobsPro(userId);
    if (!pro && !(await topMatchJobIds(userId, FREE_FULL_MATCHES)).includes(jobId)) {
      return sendJobsProRequired(reply, "Upgrade to Pro to see how you fit every job, not just your top matches.");
    }

    let fit = await storedFit(userId, jobId, candidate.hash);
    if (!fit) {
      if (pro) {
        const limited = await takeRateLimit([`jobs-fit:${userId}`], [{ ms: DAY_MS, max: FIT_ANALYSES_PER_DAY }]);
        if (!limited.ok) {
          reply.header("Retry-After", String(limited.retryAfterSeconds));
          return sendError(reply, 429, "RATE_LIMITED", "You've reached today's fit analyses. More tomorrow.");
        }
      }
      const ai = await takeAiCall(userId, "job_fit");
      if (!ai.ok) return sendAiRefusal(reply, ai);
      fit = await analyzeFit(userId, jobId, candidate);
      if (!fit) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    }
    return reply.send({
      data: { jobId, score: fit.score, analyzedAt: fit.analyzedAt, ...(pro ? fullFitView(fit.analysis) : freeFitView(fit.analysis)) },
      error: null,
    });
  });
}
