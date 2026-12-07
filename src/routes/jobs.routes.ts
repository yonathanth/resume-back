import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getJob, searchJobs } from "../services/jobs/jobs.service";
import { JOB_CATEGORY_KEYS } from "../services/jobs/categories";
import { METROS } from "../services/jobs/metros";
import { sendError } from "../utils/http-error";
import { prisma } from "../db/client";

/** Jobs per sitemap page (Google allows 50,000). */
const SITEMAP_PAGE_SIZE = 40_000;

// "remote,hybrid" or repeated ?workplace=remote&workplace=hybrid.
const list = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((v) => (Array.isArray(v) ? v : v.split(",")).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.enum(values)).max(values.length))
    .optional();

const searchQuerySchema = z.object({
  q: z.string().max(120).optional(),
  category: z.enum(JOB_CATEGORY_KEYS).optional(),
  country: z
    .string()
    .regex(/^[A-Za-z]{2}$/, "country must be a 2-letter code")
    .optional(),
  workplace: list(["remote", "hybrid", "onsite"]),
  employmentType: list(["full_time", "part_time", "contract", "internship", "temporary"]),
  postedWithinDays: z.coerce.number().int().min(1).max(90).optional(),
  page: z.coerce.number().int().min(1).max(500).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(50).optional().default(20),
});

const idParamsSchema = z.object({ id: z.string().uuid() });

export async function jobsRoutes(app: FastifyInstance) {
  // Browsing and reading jobs is open to everyone, signed in or not.
  app.get("/api/v1/jobs", async (request, reply) => {
    const parsed = searchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return sendError(reply, 400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid query");
    }
    return reply.send({ data: await searchJobs(parsed.data), error: null });
  });

  // The cities job preferences can narrow matches to. Fixed list: cache a day.
  app.get("/api/v1/jobs/metros", async (_request, reply) => {
    reply.header("Cache-Control", "public, max-age=86400");
    return reply.send({ data: { items: METROS.map(({ key, name, country }) => ({ key, name, country })) }, error: null });
  });

  // Open jobs for the site's sitemaps: ids and last change, SITEMAP_PAGE_SIZE
  // a page (under Google's 50,000 per sitemap). ?page=N from 0; `pages` says
  // how many there are. Cached for an hour by the site.
  app.get("/api/v1/jobs/sitemap", async (request, reply) => {
    const page = Math.max(0, Math.floor(Number((request.query as { page?: string }).page ?? 0)) || 0);
    const where = { closedAt: null };
    const [total, items] = await Promise.all([
      prisma.job.count({ where }),
      prisma.job.findMany({ where, orderBy: { id: "asc" }, skip: page * SITEMAP_PAGE_SIZE, take: SITEMAP_PAGE_SIZE, select: { id: true, updatedAt: true } }),
    ]);
    reply.header("Cache-Control", "public, max-age=3600");
    return reply.send({ data: { items, total, pages: Math.max(1, Math.ceil(total / SITEMAP_PAGE_SIZE)) }, error: null });
  });

  app.get("/api/v1/jobs/:id", async (request, reply) => {
    const parsed = idParamsSchema.safeParse(request.params);
    if (!parsed.success) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    const job = await getJob(parsed.data.id);
    if (!job) return sendError(reply, 404, "NOT_FOUND", "Job not found");
    return reply.send({ data: job, error: null });
  });
}
