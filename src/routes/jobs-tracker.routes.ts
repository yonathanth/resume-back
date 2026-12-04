import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/client";
import { requireAuth } from "../middleware/auth.middleware";
import { sendAiRefusal, takeAiCall } from "../middleware/ai-rate-limit.middleware";
import { resolveAccess } from "../services/access.service";
import { COVER_LETTER_SELECT, CoverLetterSourceError, coverLetterHtml, generateCoverLetter } from "../services/jobs/cover-letter.service";
import { renderHtmlToPdf } from "../services/render.service";
import { sendError } from "../utils/http-error";
import { takeRateLimit } from "../utils/rate-limit";

// Saved jobs with where each application stands (the tracker), and cover
// letters for a job. Saving is open to every plan (Free up to
// FREE_SAVED_JOBS); cover letters are Pro.

export const TRACKER_STATUSES = ["saved", "applied", "interviewing", "offer", "rejected"] as const;
export const FREE_SAVED_JOBS = 10;
const COVER_LETTERS_PER_DAY = 30;
const DAY_MS = 24 * 60 * 60_000;

const idParams = z.object({ id: z.string().uuid() });
const saveBody = z.object({
  status: z.enum(TRACKER_STATUSES).optional(),
  note: z.string().max(2000).nullable().optional(),
});
const listQuery = z.object({ status: z.enum(TRACKER_STATUSES).optional() });
const coverLetterBody = z.object({
  cvDocumentId: z.string().uuid().nullable().optional(),
  notes: z.string().max(1000).optional(),
});
const coverLetterEdit = z.object({ content: z.string().trim().min(1).max(10_000) });

const SAVED_JOB_SELECT = {
  id: true,
  title: true,
  companyName: true,
  locationText: true,
  workplaceType: true,
  employmentType: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  postedAt: true,
  firstSeenAt: true,
  closedAt: true,
  applyUrl: true,
} as const;

async function isPaid(userId: string) {
  return Boolean((await resolveAccess(userId))?.isPaid);
}

export async function jobsTrackerRoutes(app: FastifyInstance) {
  app.get("/api/v1/jobs/saved", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid query");
    const userId = request.userId;
    const [items, pro] = await Promise.all([
      prisma.savedJob.findMany({
        where: { userId, ...(parsed.data.status ? { status: parsed.data.status } : {}) },
        orderBy: { updatedAt: "desc" },
        take: 500,
        select: { status: true, note: true, appliedAt: true, createdAt: true, updatedAt: true, job: { select: SAVED_JOB_SELECT } },
      }),
      isPaid(userId),
    ]);
    const counts = Object.fromEntries(TRACKER_STATUSES.map((s) => [s, 0])) as Record<(typeof TRACKER_STATUSES)[number], number>;
    for (const row of await prisma.savedJob.groupBy({ by: ["status"], where: { userId }, _count: true })) {
      if (row.status in counts) counts[row.status as keyof typeof counts] = row._count;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return reply.send({ data: { items, counts, total, limit: pro ? null : FREE_SAVED_JOBS }, error: null });
  });

  // Saves a job, or moves it to another stage / changes its note.
  app.put("/api/v1/jobs/:id/saved", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const body = saveBody.safeParse(request.body ?? {});
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    if (!body.success) return sendError(reply, 400, "VALIDATION_ERROR", body.error.issues[0]?.message ?? "Invalid request body");
    const userId = request.userId;
    const jobId = params.data.id;

    const [job, existing] = await Promise.all([
      prisma.job.findUnique({ where: { id: jobId }, select: { id: true } }),
      prisma.savedJob.findUnique({ where: { userId_jobId: { userId, jobId } }, select: { status: true, appliedAt: true } }),
    ]);
    if (!job) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    if (!existing && !(await isPaid(userId)) && (await prisma.savedJob.count({ where: { userId } })) >= FREE_SAVED_JOBS) {
      return sendError(reply, 402, "PRO_REQUIRED", `Free accounts can save up to ${FREE_SAVED_JOBS} jobs. Upgrade to Pro to save and track as many as you like.`);
    }

    const status = body.data.status ?? existing?.status ?? "saved";
    // The first move past "saved" is when they applied; later stages keep that date.
    const appliedAt = status === "saved" ? null : (existing?.appliedAt ?? new Date());
    const data = { status, appliedAt, ...(body.data.note !== undefined ? { note: body.data.note } : {}) };
    const saved = await prisma.savedJob.upsert({
      where: { userId_jobId: { userId, jobId } },
      create: { userId, jobId, ...data },
      update: data,
      select: { status: true, note: true, appliedAt: true, updatedAt: true },
    });
    return reply.send({ data: saved, error: null });
  });

  app.delete("/api/v1/jobs/:id/saved", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    await prisma.savedJob.deleteMany({ where: { userId: request.userId, jobId: params.data.id } });
    return reply.send({ data: { removed: true }, error: null });
  });

  // Every cover letter of theirs, newest first, with the job it's for (the
  // Builder's documents and the full list on Past projects).
  app.get("/api/v1/cover-letters", { preHandler: requireAuth }, async (request, reply) => {
    const letters = await prisma.coverLetter.findMany({
      where: { userId: request.userId },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: { ...COVER_LETTER_SELECT, job: { select: { id: true, title: true, companyName: true } } },
    });
    return reply.send({ data: letters, error: null });
  });

  app.get("/api/v1/jobs/:id/cover-letters", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    const letters = await prisma.coverLetter.findMany({
      where: { userId: request.userId, jobId: params.data.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: COVER_LETTER_SELECT,
    });
    return reply.send({ data: letters, error: null });
  });

  app.post("/api/v1/jobs/:id/cover-letters", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const body = coverLetterBody.safeParse(request.body ?? {});
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    if (!body.success) return sendError(reply, 400, "VALIDATION_ERROR", body.error.issues[0]?.message ?? "Invalid request body");
    const userId = request.userId;
    if (!(await isPaid(userId))) {
      return sendError(reply, 402, "PRO_REQUIRED", "Cover letters come with Pro. Upgrade to write one for every job you apply to.");
    }
    const limited = await takeRateLimit([`cover-letter:${userId}`], [{ ms: DAY_MS, max: COVER_LETTERS_PER_DAY }]);
    if (!limited.ok) {
      reply.header("Retry-After", String(limited.retryAfterSeconds));
      return sendError(reply, 429, "RATE_LIMITED", "You've written a lot of cover letters today. More tomorrow.");
    }
    const ai = await takeAiCall(userId, "cover_letter");
    if (!ai.ok) return sendAiRefusal(reply, ai);
    try {
      const letter = await generateCoverLetter(userId, params.data.id, body.data);
      if (!letter) return sendError(reply, 404, "NOT_FOUND", "Job not found");
      return reply.send({ data: letter, error: null });
    } catch (err) {
      if (err instanceof CoverLetterSourceError) return sendError(reply, 409, "NEEDS_CV", err.message);
      throw err;
    }
  });

  app.patch("/api/v1/cover-letters/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    const body = coverLetterEdit.safeParse(request.body ?? {});
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Cover letter not found");
    if (!body.success) return sendError(reply, 400, "VALIDATION_ERROR", body.error.issues[0]?.message ?? "Invalid request body");
    const { count } = await prisma.coverLetter.updateMany({ where: { id: params.data.id, userId: request.userId }, data: { content: body.data.content } });
    if (!count) return sendError(reply, 404, "NOT_FOUND", "Cover letter not found");
    const letter = await prisma.coverLetter.findUnique({ where: { id: params.data.id }, select: COVER_LETTER_SELECT });
    return reply.send({ data: letter, error: null });
  });

  app.delete("/api/v1/cover-letters/:id", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Cover letter not found");
    await prisma.coverLetter.deleteMany({ where: { id: params.data.id, userId: request.userId } });
    return reply.send({ data: { removed: true }, error: null });
  });

  // The letter as a PDF. Letters they wrote stay downloadable after Pro ends.
  app.get("/api/v1/cover-letters/:id/pdf", { preHandler: requireAuth }, async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return sendError(reply, 404, "NOT_FOUND", "Cover letter not found");
    const letter = await prisma.coverLetter.findFirst({
      where: { id: params.data.id, userId: request.userId },
      select: { content: true, job: { select: { companyName: true } } },
    });
    if (!letter) return sendError(reply, 404, "NOT_FOUND", "Cover letter not found");
    const pdf = await renderHtmlToPdf(coverLetterHtml(letter.content));
    const name = `Cover letter - ${letter.job.companyName}`.replace(/[^\w .-]+/g, "").slice(0, 80) || "Cover letter";
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Disposition", `attachment; filename="${name}.pdf"`)
      .send(pdf);
  });
}
