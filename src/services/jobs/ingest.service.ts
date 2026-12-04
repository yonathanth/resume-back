import type { Prisma } from "@prisma/client";
import { env } from "../../config/env";
import { JOB_COMPANY_SEED } from "../../config/job-companies";
import { prisma } from "../../db/client";
import { embedPendingJobs } from "./embed.service";
import { htmlToText } from "./html";
import { detectLanguage } from "./language";
import { isUsajobsConfigured } from "./sources/usajobs";
import { isInMarket } from "./location";
import { jobContentHash } from "./sources/common";
import { fetchBoard, sourceOf } from "./sources";
import { ATS_TYPES, BoardFetchError, type AtsType, type NormalizedJob } from "./types";

// Polls employers' public job boards and keeps the Job table in step with them:
// new jobs are added, changed ones updated, and jobs that left their board are
// closed (closedAt), never deleted, so saved jobs and matches keep pointing at
// something. Each board is fetched every JOBS_REFRESH_HOURS.

const TICK_INTERVAL_MS = 5 * 60_000;
const FIRST_TICK_DELAY_MS = 30_000;
// Boards per background tick, and fetched at once.
const BOARDS_PER_TICK = 40;
const CONCURRENCY = 4;
// A board that doesn't exist any more (404) is switched off after this many
// failures in a row; one that fails some other way, after FAILS_TO_DISABLE.
const NOT_FOUND_FAILS_TO_DISABLE = 3;
const FAILS_TO_DISABLE = 12;
// Jobs not seen on any fetch for this long are closed even if their board
// stopped being fetched (switched off, removed from the seed).
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;
const WRITE_CHUNK = 200;
// Jobs embedded per background tick (about 20 per second).
const EMBED_PER_TICK = 2000;

export interface BoardIngestResult {
  companyId: string;
  ok: boolean;
  fetched: number;
  inMarket: number;
  created: number;
  updated: number;
  closed: number;
  error?: string;
}

// "Spontaneous application", "Don't see the right role?" and the like: talent
// pools some boards list as jobs. Not jobs anyone can be matched to.
const PLACEHOLDER_TITLE =
  /spontaneous application|general application|open application|unsolicited application|talent (pool|community|network)|don.t see (the|a|your) (perfect|right)|future (opportunities|openings)|initiativbewerbung|candidature spontan/i;

export function isPlaceholderJob(title: string): boolean {
  return PLACEHOLDER_TITLE.test(title);
}

/** Adds seed boards that aren't in the database yet (USAJOBS once its key is set). */
export async function syncCompanySeed(): Promise<number> {
  const seed = [...JOB_COMPANY_SEED, ...(isUsajobsConfigured() ? [{ ats: "usajobs" as const, slug: "all", name: "USAJOBS" }] : [])];
  const { count } = await prisma.jobCompany.createMany({
    data: seed.map((c) => ({ ats: c.ats, slug: c.slug, name: c.name })),
    skipDuplicates: true,
  });
  return count;
}

function toJobData(job: NormalizedJob, hash: string, companyName: string) {
  return {
    companyName: job.companyName?.trim() || companyName,
    language: job.language ?? detectLanguage(`${job.title}\n${htmlToText(job.descriptionHtml)}`),
    title: job.title,
    descriptionHtml: job.descriptionHtml,
    department: job.department,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    locationText: job.locationText,
    countryCodes: job.countryCodes,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    salaryPeriod: job.salaryPeriod,
    url: job.url,
    applyUrl: job.applyUrl,
    postedAt: job.postedAt,
    contentHash: hash,
  };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Fetches one board and applies it to the Job table. A failed fetch is recorded on the board; database errors are thrown. */
export async function ingestCompany(company: { id: string; ats: string; slug: string; name: string; failCount: number }): Promise<BoardIngestResult> {
  const ats = company.ats as AtsType;
  const result: BoardIngestResult = { companyId: company.id, ok: false, fetched: 0, inMarket: 0, created: 0, updated: 0, closed: 0 };
  if (!ATS_TYPES.includes(ats)) {
    await prisma.jobCompany.update({ where: { id: company.id }, data: { active: false, lastError: `Unknown ATS "${company.ats}"` } });
    return { ...result, error: "unknown ats" };
  }

  const source = sourceOf(ats);
  // What this board already has: sources with a call per job only fetch the new ones.
  const known = new Set((await prisma.job.findMany({ where: { companyId: company.id }, select: { externalId: true } })).map((j) => j.externalId));

  let jobs: NormalizedJob[];
  let deferredIds: string[] = [];
  try {
    const board = await fetchBoard(ats, company.slug, { known });
    jobs = board.jobs;
    deferredIds = board.deferredIds ?? [];
  } catch (err) {
    const notFound = err instanceof BoardFetchError && err.status === 404;
    const failCount = company.failCount + 1;
    const disable = failCount >= (notFound ? NOT_FOUND_FAILS_TO_DISABLE : FAILS_TO_DISABLE);
    const message = err instanceof Error ? err.message : String(err);
    await prisma.jobCompany.update({
      where: { id: company.id },
      data: { failCount, lastError: message.slice(0, 500), ...(disable ? { active: false, openJobs: 0 } : {}) },
    });
    if (disable) await prisma.job.updateMany({ where: { companyId: company.id, closedAt: null }, data: { closedAt: new Date() } });
    return { ...result, error: message };
  }

  const now = new Date();
  // A board can list the same job twice (one per location on some boards).
  const unique = new Map<string, NormalizedJob>();
  for (const job of jobs) if (job.title && (job.url || job.keepContent) && !unique.has(job.externalId)) unique.set(job.externalId, job);
  const wanted = [...unique.values()].filter((j) => isInMarket(j.countryCodes) && !isPlaceholderJob(j.title));
  result.fetched = unique.size;
  result.inMarket = wanted.length;

  const existing = new Map(
    (
      await prisma.job.findMany({
        where: { source, externalId: { in: wanted.map((j) => j.externalId) } },
        select: { id: true, externalId: true, contentHash: true, closedAt: true, companyId: true },
      })
    ).map((j) => [j.externalId, j]),
  );

  const toCreate: Prisma.JobCreateManyInput[] = [];
  const toUpdate: { id: string; data: Prisma.JobUpdateInput }[] = [];
  const unchangedIds: string[] = [];
  const reopenIds: string[] = [];
  for (const job of wanted) {
    // Listed again but not re-fetched: what we stored still stands.
    if (job.keepContent) {
      const prev = existing.get(job.externalId);
      if (prev?.closedAt) reopenIds.push(prev.id);
      else if (prev) unchangedIds.push(prev.id);
      continue;
    }
    const hash = jobContentHash(job);
    const data = toJobData(job, hash, company.name);
    const prev = existing.get(job.externalId);
    if (!prev) {
      toCreate.push({ ...data, source, externalId: job.externalId, companyId: company.id, firstSeenAt: now, lastSeenAt: now });
    } else if (prev.contentHash !== hash || prev.closedAt || prev.companyId !== company.id) {
      toUpdate.push({ id: prev.id, data: { ...data, company: { connect: { id: company.id } }, closedAt: null, lastSeenAt: now } });
    } else {
      unchangedIds.push(prev.id);
    }
  }

  for (const batch of chunks(toCreate, WRITE_CHUNK)) {
    result.created += (await prisma.job.createMany({ data: batch, skipDuplicates: true })).count;
  }
  for (const batch of chunks(toUpdate, 25)) {
    await prisma.$transaction(batch.map((u) => prisma.job.update({ where: { id: u.id }, data: u.data })));
    result.updated += batch.length;
  }
  for (const batch of chunks(unchangedIds, 1000)) {
    await prisma.job.updateMany({ where: { id: { in: batch } }, data: { lastSeenAt: now } });
  }
  for (const batch of chunks(reopenIds, 1000)) {
    await prisma.job.updateMany({ where: { id: { in: batch } }, data: { lastSeenAt: now, closedAt: null } });
  }
  // Whatever this board had open before and doesn't list now has closed
  // (jobs it lists but we didn't get to this run are still open).
  const stillListed = [...wanted.map((j) => j.externalId), ...deferredIds];
  result.closed = (
    await prisma.job.updateMany({
      where: { companyId: company.id, closedAt: null, externalId: { notIn: stillListed } },
      data: { closedAt: now },
    })
  ).count;

  await prisma.jobCompany.update({
    where: { id: company.id },
    data: { lastSuccessAt: now, failCount: 0, lastError: null, openJobs: wanted.length + deferredIds.length },
  });
  result.ok = true;
  return result;
}

/**
 * Claims up to `limit` boards that are due and ingests them. A board is
 * claimed by moving its lastFetchedAt forward only if nobody else did first,
 * so several servers can run this at once without fetching a board twice.
 */
export async function runJobIngestion(opts: { limit?: number; all?: boolean } = {}): Promise<BoardIngestResult[]> {
  const now = new Date();
  const cutoff = opts.all ? now : new Date(now.getTime() - env.JOBS_REFRESH_HOURS * 60 * 60_000);
  const due = await prisma.jobCompany.findMany({
    where: { active: true, OR: [{ lastFetchedAt: null }, { lastFetchedAt: { lt: cutoff } }] },
    orderBy: { lastFetchedAt: { sort: "asc", nulls: "first" } },
    take: opts.limit ?? BOARDS_PER_TICK,
    select: { id: true, ats: true, slug: true, name: true, failCount: true, lastFetchedAt: true },
  });

  const results: BoardIngestResult[] = [];
  const queue = [...due];
  const worker = async () => {
    for (let company = queue.shift(); company; company = queue.shift()) {
      const claimed = await prisma.jobCompany.updateMany({
        where: { id: company.id, lastFetchedAt: company.lastFetchedAt },
        data: { lastFetchedAt: new Date() },
      });
      if (claimed.count === 0) continue;
      try {
        results.push(await ingestCompany(company));
      } catch (err) {
        // A database hiccup on one board: it's retried on its next turn.
        const error = err instanceof Error ? err.message.slice(0, 300) : String(err);
        results.push({ companyId: company.id, ok: false, fetched: 0, inMarket: 0, created: 0, updated: 0, closed: 0, error });
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  await prisma.job.updateMany({
    where: { closedAt: null, lastSeenAt: { lt: new Date(Date.now() - STALE_AFTER_MS) } },
    data: { closedAt: new Date() },
  });
  return results;
}

let running = false;
let seeded = false;

/** Background polling (server.ts), when JOBS_INGEST_ENABLED. One pass at a time per server. */
export function startJobIngestion() {
  if (!env.JOBS_INGEST_ENABLED) return;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      if (!seeded) {
        await syncCompanySeed();
        seeded = true;
      }
      const results = await runJobIngestion();
      if (results.length) {
        const sum = (k: "created" | "updated" | "closed") => results.reduce((s, r) => s + r[k], 0);
        const failed = results.filter((r) => !r.ok).length;
        console.log(`[jobs] ${results.length} boards: +${sum("created")} new, ${sum("updated")} updated, ${sum("closed")} closed${failed ? `, ${failed} failed` : ""}`);
      }
      // New and changed jobs need their vectors before they can be matched.
      if (env.VERTEX_API_KEY && env.VERTEX_PROJECT) {
        const embedded = await embedPendingJobs(EMBED_PER_TICK);
        if (embedded) console.log(`[jobs] embedded ${embedded} jobs`);
      }
    } catch (err) {
      console.error("[jobs] ingestion failed", err);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), FIRST_TICK_DELAY_MS).unref();
  setInterval(() => void run(), TICK_INTERVAL_MS).unref();
}
