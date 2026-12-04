import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db/client";
import { requirePermission } from "../../middleware/auth.middleware";
import { ingestCompany } from "../../services/jobs/ingest.service";
import { ATS_TYPES } from "../../services/jobs/types";
import { sendError } from "../../utils/http-error";
import { audit, daysAgo, paged, pageArgs, paginationSchema, parseOr400, uuidParam } from "./helpers";

// Jobs: how many there are and where they come from, each board's health
// (last fetch, failures, open jobs), how people use matching, whether job
// alert emails go out, and which jobs people save. Boards can be added,
// switched off/on and fetched on demand.

const sourcesQuery = paginationSchema.extend({
  status: z.enum(["all", "failing", "inactive", "active"]).default("all"),
  ats: z.string().trim().max(40).optional(),
  q: z.string().trim().max(100).optional(),
});

const toggleBody = z.object({ active: z.boolean() });

// A board to add: the ATS and the board's name in its URLs ("stripe" in
// boards.greenhouse.io/stripe; "tenant.wd5/Site" for Workday).
const addBody = z.object({
  ats: z.enum(ATS_TYPES),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9._\-/]+$/, "Use the board's name as it appears in its URL"),
  name: z.string().trim().min(1).max(120),
});

export async function adminJobsRoutes(app: FastifyInstance) {
  app.get("/api/v1/admin/jobs/overview", { preHandler: requirePermission("overview:read") }, async (_request, reply) => {
    const dayAgo = daysAgo(1);
    // Few queries, a few at a time: the counts are folded into single scans so
    // the page doesn't take a dozen pool connections at once.
    const [[jobs], [boards], [usage]] = await Promise.all([
      prisma.$queryRaw<{ open: number; embedded: number; newToday: number; closedToday: number }[]>`
        SELECT count(*) FILTER (WHERE "closedAt" IS NULL)::int AS open,
               count(*) FILTER (WHERE "closedAt" IS NULL AND "embeddingHash" IS NOT NULL)::int AS embedded,
               count(*) FILTER (WHERE "firstSeenAt" >= ${dayAgo})::int AS "newToday",
               count(*) FILTER (WHERE "closedAt" >= ${dayAgo})::int AS "closedToday"
        FROM "Job"`,
      prisma.$queryRaw<{ total: number; failing: number; inactive: number; lastSuccessAt: Date | null }[]>`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE active AND "failCount" > 0)::int AS failing,
               count(*) FILTER (WHERE NOT active)::int AS inactive,
               max("lastSuccessAt") AS "lastSuccessAt"
        FROM "JobCompany"`,
      prisma.$queryRaw<{ matchingUsers: number; matches: number; savedJobs: number; applied: number; coverLetters: number; daily: number; weekly: number; off: number }[]>`
        SELECT (SELECT count(*) FROM "JobPreferences" WHERE "profileHash" IS NOT NULL)::int AS "matchingUsers",
               (SELECT count(*) FROM "JobMatch")::int AS matches,
               (SELECT count(*) FROM "SavedJob")::int AS "savedJobs",
               (SELECT count(*) FROM "SavedJob" WHERE status IN ('applied', 'interviewing', 'offer'))::int AS applied,
               (SELECT count(*) FROM "CoverLetter")::int AS "coverLetters",
               (SELECT count(*) FROM "JobPreferences" WHERE "alertFrequency" = 'daily')::int AS daily,
               (SELECT count(*) FROM "JobPreferences" WHERE "alertFrequency" = 'weekly')::int AS weekly,
               (SELECT count(*) FROM "JobPreferences" WHERE "alertFrequency" = 'off')::int AS off`,
    ]);
    const weekAgo = daysAgo(7);
    const [bySource, byLanguage, [alerts], topSaved] = await Promise.all([
      prisma.job.groupBy({ by: ["source"], where: { closedAt: null }, _count: { _all: true } }),
      prisma.job.groupBy({ by: ["language"], where: { closedAt: null }, _count: { _all: true } }),
      // Job alert emails in the last 7 days, and the last one sent.
      prisma.$queryRaw<{ sent: number; failed: number; skipped: number; lastSentAt: Date | null }[]>`
        SELECT count(*) FILTER (WHERE status = 'sent' AND "createdAt" >= ${weekAgo})::int AS sent,
               count(*) FILTER (WHERE status = 'failed' AND "createdAt" >= ${weekAgo})::int AS failed,
               count(*) FILTER (WHERE status = 'skipped' AND "createdAt" >= ${weekAgo})::int AS skipped,
               max("createdAt") FILTER (WHERE status = 'sent') AS "lastSentAt"
        FROM "EmailLog" WHERE kind = 'job_alert'`,
      // The jobs most people saved, open ones first: what people go for.
      prisma.$queryRaw<{ id: string; title: string; companyName: string; closed: boolean; saves: number; applied: number }[]>`
        SELECT j.id, j.title, j."companyName", j."closedAt" IS NOT NULL AS closed,
               count(*)::int AS saves,
               count(*) FILTER (WHERE s."appliedAt" IS NOT NULL OR s.status IN ('applied', 'interviewing', 'offer'))::int AS applied
        FROM "SavedJob" s JOIN "Job" j ON j.id = s."jobId"
        GROUP BY j.id
        ORDER BY saves DESC, applied DESC
        LIMIT 8`,
    ]);
    const { daily, weekly, off, ...rest } = usage;
    return reply.send({
      data: {
        jobs,
        bySource: bySource.map((s) => ({ source: s.source, open: s._count._all })).sort((a, b) => b.open - a.open),
        byLanguage: byLanguage.map((l) => ({ language: l.language, open: l._count._all })).sort((a, b) => b.open - a.open),
        boards,
        usage: { ...rest, alerts: { daily, weekly, off } },
        alertEmails: alerts,
        topSaved,
      },
      error: null,
    });
  });

  app.get("/api/v1/admin/jobs/sources", { preHandler: requirePermission("overview:read") }, async (request, reply) => {
    const query = parseOr400(sourcesQuery, request.query, reply);
    if (!query) return;
    const where: Prisma.JobCompanyWhereInput = {
      ...(query.status === "failing" && { active: true, failCount: { gt: 0 } }),
      ...(query.status === "inactive" && { active: false }),
      ...(query.status === "active" && { active: true }),
      ...(query.ats && { ats: query.ats }),
      ...(query.q && { OR: [{ name: { contains: query.q, mode: "insensitive" } }, { slug: { contains: query.q, mode: "insensitive" } }] }),
    };
    const [total, items, atsCounts] = await Promise.all([
      prisma.jobCompany.count({ where }),
      prisma.jobCompany.findMany({
        where,
        // Failing boards first, then the biggest.
        orderBy: [{ failCount: "desc" }, { openJobs: "desc" }, { name: "asc" }],
        ...pageArgs(query),
        select: { id: true, ats: true, slug: true, name: true, active: true, openJobs: true, failCount: true, lastError: true, lastFetchedAt: true, lastSuccessAt: true },
      }),
      prisma.jobCompany.groupBy({ by: ["ats"], _count: { _all: true }, _sum: { openJobs: true } }),
    ]);
    return reply.send({
      data: {
        ...paged(items, total, query),
        byAts: atsCounts.map((a) => ({ ats: a.ats, boards: a._count._all, openJobs: a._sum.openJobs ?? 0 })).sort((a, b) => b.openJobs - a.openJobs),
      },
      error: null,
    });
  });

  // Add an employer's board, and fetch it right away so a wrong slug shows at once.
  app.post("/api/v1/admin/jobs/sources", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const body = parseOr400(addBody, request.body ?? {}, reply);
    if (!body) return;
    const slug = body.ats === "workday" ? body.slug : body.slug.toLowerCase();
    const existing = await prisma.jobCompany.findUnique({ where: { ats_slug: { ats: body.ats, slug } }, select: { id: true, name: true } });
    if (existing) return sendError(reply, 409, "ALREADY_EXISTS", `${existing.name} is already on the list`);
    const board = await prisma.jobCompany.create({
      data: { ats: body.ats, slug, name: body.name, lastFetchedAt: new Date() },
      select: { id: true, ats: true, slug: true, name: true, failCount: true },
    });
    const result = await ingestCompany(board);
    await audit(request, {
      action: "jobs.source.add",
      targetType: "JobCompany",
      targetId: board.id,
      summary: result.ok
        ? `Added ${board.name} (${board.ats}/${slug}): ${result.inMarket} jobs in our market, +${result.created} new`
        : `Added ${board.name} (${board.ats}/${slug}); the first fetch failed: ${result.error}`,
    });
    return reply.send({ data: { id: board.id, ...result }, error: null });
  });

  // Switch a board off (its jobs close) or back on (fetched on the next run).
  app.patch("/api/v1/admin/jobs/sources/:id", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const params = parseOr400(uuidParam, request.params, reply);
    const body = params && parseOr400(toggleBody, request.body ?? {}, reply);
    if (!params || !body) return;
    const board = await prisma.jobCompany.findUnique({ where: { id: params.id }, select: { id: true, name: true, ats: true, active: true } });
    if (!board) return sendError(reply, 404, "NOT_FOUND", "Board not found");
    await prisma.jobCompany.update({
      where: { id: board.id },
      data: body.active ? { active: true, failCount: 0, lastError: null, lastFetchedAt: null } : { active: false, openJobs: 0 },
    });
    let closed = 0;
    if (!body.active) closed = (await prisma.job.updateMany({ where: { companyId: board.id, closedAt: null }, data: { closedAt: new Date() } })).count;
    await audit(request, {
      action: body.active ? "jobs.source.enable" : "jobs.source.disable",
      targetType: "JobCompany",
      targetId: board.id,
      summary: `${body.active ? "Turned on" : "Turned off"} ${board.name} (${board.ats})${closed ? `, closed ${closed} jobs` : ""}`,
    });
    return reply.send({ data: { active: body.active, closed }, error: null });
  });

  // Fetch one board now instead of waiting for its turn.
  app.post("/api/v1/admin/jobs/sources/:id/fetch", { preHandler: requirePermission("settings:write") }, async (request, reply) => {
    const params = parseOr400(uuidParam, request.params, reply);
    if (!params) return;
    const board = await prisma.jobCompany.findUnique({ where: { id: params.id }, select: { id: true, ats: true, slug: true, name: true, failCount: true } });
    if (!board) return sendError(reply, 404, "NOT_FOUND", "Board not found");
    await prisma.jobCompany.update({ where: { id: board.id }, data: { lastFetchedAt: new Date() } });
    const result = await ingestCompany(board);
    await audit(request, {
      action: "jobs.source.fetch",
      targetType: "JobCompany",
      targetId: board.id,
      summary: result.ok ? `Fetched ${board.name}: +${result.created} new, ${result.updated} updated, ${result.closed} closed` : `Fetching ${board.name} failed: ${result.error}`,
    });
    return reply.send({ data: result, error: null });
  });
}
