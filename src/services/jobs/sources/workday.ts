import { env } from "../../../config/env";
import { cleanDescriptionHtml, htmlToText } from "../html";
import { countriesForJob, countriesIn, isInMarket, workplaceFromText } from "../location";
import { BoardFetchError, type BoardResult, type FetchContext, type NormalizedJob, type SalaryPeriod } from "../types";
import { normalizeEmploymentType, tidyTitle, toDate } from "./common";

// Workday career sites (most large US employers outside tech: health systems,
// insurers, banks, retailers, universities). Each site is backed by a public
// JSON API with no key:
//   list:   POST https://<tenant>.<wdN>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs
//   detail: GET  …/wday/cxs/<tenant>/<site><externalPath>
// A board's slug is "<tenant>.<wdN>/<site>", e.g. "nvidia.wd5/NVIDIAExternalCareerSite".
//
// The list has no descriptions (and says "2 Locations" rather than where), so
// like SmartRecruiters each new job needs its own call: jobs we already have
// are kept as they are, and at most DETAILS_PER_RUN new ones are fetched per
// run, the rest on the next. The list comes newest first and Workday stops
// paging at 2,000 results, more than JOBS_MAX_PER_BOARD keeps anyway.
//
// Workday limits requests per IP address across all its customers (429 Too
// Many Requests), so every Workday request in this process goes through one
// queue: one at a time, at least MIN_GAP_MS apart, and a 429 pauses the queue
// for every board, not just the one that got it.

const PAGE = 20; // Workday's maximum
const LIST_LIMIT = 2_000;
const DETAILS_PER_RUN = 150;
const TIMEOUT_MS = 30_000;
const MIN_GAP_MS = 1_000;
const TRIES = 3;
const BACKOFF_MS = 30_000;

export interface WorkdayListPosting {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  bulletFields?: string[];
}

export interface WorkdayDetail {
  jobPostingInfo?: {
    id?: string;
    title?: string;
    jobDescription?: string;
    location?: string;
    additionalLocations?: string[];
    postedOn?: string;
    startDate?: string;
    timeType?: string;
    jobReqId?: string;
    externalUrl?: string;
    country?: { descriptor?: string };
    jobRequisitionLocation?: { descriptor?: string; country?: { descriptor?: string; alpha2Code?: string } };
    canApply?: boolean;
    posted?: boolean;
  };
  hiringOrganization?: { name?: string };
}

export interface WorkdayBoard {
  host: string;
  tenant: string;
  site: string;
}

/** "nvidia.wd5/NVIDIAExternalCareerSite" → its host, tenant and site. */
export function parseWorkdaySlug(slug: string): WorkdayBoard | null {
  const m = /^([a-z0-9-]+)\.(wd\d+)\/([A-Za-z0-9_-]+)$/i.exec(slug.trim());
  if (!m) return null;
  return { host: `${m[1]}.${m[2]}.myworkdayjobs.com`, tenant: m[1], site: m[3] };
}

const apiBase = (b: WorkdayBoard) => `https://${b.host}/wday/cxs/${b.tenant}/${b.site}`;

/** The job's id: the requisition id at the end of its path ("…_JR2024139" or "…_R-12345-1"). */
export function workdayJobId(externalPath: string): string {
  return externalPath.replace(/^\/job\//, "");
}

/**
 * Countries named by the first part of a job's path ("/job/India-Bengaluru/…",
 * "/job/US-CA-Santa-Clara/…"). Empty when the path doesn't say: such jobs are
 * fetched and placed from their details.
 */
export function countriesFromPath(externalPath: string): string[] {
  const place = /^\/job\/([^/]+)\//.exec(externalPath)?.[1];
  if (!place) return [];
  return countriesIn(decodeURIComponent(place).replace(/[-_]+/g, " "));
}

/** "Posted Today" / "Posted 3 Days Ago" / "Posted 30+ Days Ago" → how many days ago (for sorting). */
export function daysAgo(postedOn: string | undefined): number {
  const s = (postedOn ?? "").toLowerCase();
  if (s.includes("today")) return 0;
  if (s.includes("yesterday")) return 1;
  const n = /(\d+)\+?\s*day/.exec(s);
  return n ? Number(n[1]) : 999;
}

// "$85,000 - $120,000", "$24.50 – $31.00 per hour", "$120K-$150K/yr".
const PAY_RANGE =
  /\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([kK])?\s*(?:-|–|—|to)\s*(?:USD\s*)?\$?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([kK])?([^.\n]{0,60})/;

/** A US dollar pay range written in the description, when there is one. */
export function salaryFromText(text: string): { min: number; max: number; period: SalaryPeriod } | null {
  const m = PAY_RANGE.exec(text);
  if (!m) return null;
  const num = (v: string, k: string | undefined) => Number(v.replace(/,/g, "")) * (k ? 1000 : 1);
  let min = num(m[1], m[2]);
  let max = num(m[3], m[4] ?? m[2]);
  if (!min || !max) return null;
  if (min > max) [min, max] = [max, min];
  const after = m[5].toLowerCase();
  // Stated per hour, or small enough that it can only be hourly.
  const period: SalaryPeriod = /hour|hr\b|hourly/.test(after) || max < 300 ? "hour" : /month/.test(after) ? "month" : "year";
  // A year's pay under $10k or an hour's over $500: not a pay range we understood.
  if ((period === "year" && min < 10_000) || (period === "hour" && max > 500)) return null;
  return { min: Math.round(min), max: Math.round(max), period };
}

/** A full posting from its detail, or null when it isn't open for applications. */
export function normalizeWorkdayDetail(d: WorkdayDetail, board: WorkdayBoard, externalPath: string): NormalizedJob | null {
  const i = d.jobPostingInfo;
  if (!i?.title || i.posted === false || i.canApply === false) return null;
  const locations = [i.location, ...(i.additionalLocations ?? [])].filter((x): x is string => Boolean(x?.trim()));
  const countryCodes = countriesForJob(locations, [i.jobRequisitionLocation?.country?.alpha2Code, i.country?.descriptor]);
  const text = htmlToText(i.jobDescription ?? "");
  const pay = countryCodes.includes("US") ? salaryFromText(text) : null;
  const url = i.externalUrl || `https://${board.host}/${board.site}${externalPath}`;
  return {
    externalId: workdayJobId(externalPath),
    title: tidyTitle(i.title),
    descriptionHtml: cleanDescriptionHtml(i.jobDescription ?? ""),
    department: null,
    employmentType: normalizeEmploymentType(i.timeType, i.title),
    workplaceType: workplaceFromText(locations.join(" "), i.title),
    locationText: locations.join(" · ") || null,
    countryCodes,
    salaryMin: pay?.min ?? null,
    salaryMax: pay?.max ?? null,
    salaryCurrency: pay ? "USD" : null,
    salaryPeriod: pay?.period ?? null,
    url,
    applyUrl: url,
    postedAt: toDate(i.startDate),
  };
}

/** A job we already have: only what the list says, to keep it open. */
function keptPosting(p: WorkdayListPosting & { externalPath: string }): NormalizedJob {
  return {
    externalId: workdayJobId(p.externalPath),
    title: tidyTitle(p.title ?? ""),
    descriptionHtml: "",
    department: null,
    employmentType: null,
    workplaceType: "unknown",
    locationText: p.locationsText ?? null,
    countryCodes: countriesFromPath(p.externalPath),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    url: "",
    applyUrl: "",
    postedAt: null,
    keepContent: true,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The shared queue: each request waits for the one before it, then for the gap.
let queueTail: Promise<void> = Promise.resolve();
let resumeAt = 0;

function takeTurn(): Promise<void> {
  const turn = queueTail.then(async () => {
    const wait = Math.max(0, resumeAt - Date.now());
    if (wait) await sleep(wait);
    resumeAt = Date.now() + MIN_GAP_MS;
  });
  queueTail = turn.catch(() => {});
  return turn;
}

/** How long Workday asks us to wait (Retry-After, in seconds), or our own backoff. */
export function backoffMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 300) * 1000;
  return BACKOFF_MS * attempt;
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await takeTurn();
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": env.JOBS_USER_AGENT },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return (await res.json()) as T;
    const busy = res.status === 429 || res.status === 503;
    if (!busy || attempt >= TRIES) throw new BoardFetchError(res.status, `${res.status} ${res.statusText} from ${new URL(url).host}`);
    // Slow down every Workday board, not just this one.
    resumeAt = Math.max(resumeAt, Date.now() + backoffMs(res.headers.get("retry-after"), attempt));
  }
}

export async function fetchWorkdayBoard(slug: string, ctx: FetchContext): Promise<BoardResult> {
  const board = parseWorkdaySlug(slug);
  if (!board) throw new BoardFetchError(400, `Bad Workday slug "${slug}" (want tenant.wdN/site)`);
  const base = apiBase(board);

  // Every listed job in our market (or that the path doesn't place), newest first.
  const listed: (WorkdayListPosting & { externalPath: string })[] = [];
  const seen = new Set<string>();
  let total = Infinity;
  for (let offset = 0; offset < Math.min(total, LIST_LIMIT); offset += PAGE) {
    const page = await request<{ total?: number; jobPostings?: WorkdayListPosting[] }>(`${base}/jobs`, {
      appliedFacets: {},
      limit: PAGE,
      offset,
      searchText: "",
    });
    // Workday only states the total on the first page.
    if (offset === 0) total = page.total ?? 0;
    const postings = page.jobPostings ?? [];
    for (const p of postings) {
      if (!p.externalPath || !p.title || seen.has(p.externalPath)) continue;
      seen.add(p.externalPath);
      if (isInMarket(countriesFromPath(p.externalPath))) listed.push({ ...p, externalPath: p.externalPath });
    }
    if (postings.length < PAGE) break;
  }
  const inScope = listed.sort((a, b) => daysAgo(a.postedOn) - daysAgo(b.postedOn)).slice(0, env.JOBS_MAX_PER_BOARD);

  const idOf = (p: { externalPath: string }) => workdayJobId(p.externalPath);
  const jobs: NormalizedJob[] = inScope.filter((p) => ctx.known.has(idOf(p))).map(keptPosting);
  const fresh = inScope.filter((p) => !ctx.known.has(idOf(p)));
  const now = fresh.slice(0, DETAILS_PER_RUN);
  const deferredIds = fresh.slice(DETAILS_PER_RUN).map(idOf);

  // One at a time: the shared queue paces them anyway.
  for (const p of now) {
    try {
      const detail = await request<WorkdayDetail>(`${base}${p.externalPath}`);
      const job = normalizeWorkdayDetail(detail, board, p.externalPath);
      if (job) jobs.push(job);
    } catch (err) {
      // A job that's gone since the list was read: leave it out. Anything
      // else fails just this job, which is tried again next run.
      if (!(err instanceof BoardFetchError && err.status === 404)) deferredIds.push(idOf(p));
    }
  }
  return { companyName: null, jobs, deferredIds };
}
