import { env } from "../../../config/env";
import { cleanDescriptionHtml } from "../html";
import { countriesForJob, isInMarket } from "../location";
import type { BoardResult, FetchContext, NormalizedJob } from "../types";
import { fetchJson, normalizeEmploymentType, tidyTitle, toDate } from "./common";

// SmartRecruiters' public Posting API: https://developers.smartrecruiters.com/docs/posting-api
// No key. The list has no descriptions, so each new posting needs its own
// call; postings we already have are kept as they are (their list entry
// still says they're open), and at most DETAILS_PER_RUN new ones are fetched
// per run, the rest on the next.

const PAGE = 100;
const DETAILS_PER_RUN = 300;
const DETAIL_CONCURRENCY = 6;

export interface SrListPosting {
  id: string;
  name: string;
  releasedDate?: string;
  company?: { identifier?: string; name?: string };
  location?: { city?: string; region?: string; country?: string; remote?: boolean; hybrid?: boolean; fullLocation?: string };
  department?: { label?: string };
  function?: { label?: string };
  typeOfEmployment?: { id?: string; label?: string };
}

export interface SrPostingDetail extends SrListPosting {
  postingUrl?: string;
  applyUrl?: string;
  active?: boolean;
  visibility?: string;
  language?: { code?: string };
  jobAd?: { sections?: Record<string, { title?: string; text?: string }> };
}

function locationOf(p: SrListPosting) {
  const loc = p.location ?? {};
  // fullLocation leaves a gap for a blank region: "Dublin, , Ireland".
  const full = loc.fullLocation?.replace(/(,\s*)+,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").trim();
  const text = full || [loc.city, loc.region].filter(Boolean).join(", ") || null;
  return { text, countryCodes: countriesForJob([text], [loc.country]) };
}

function workplaceOf(p: SrListPosting) {
  return p.location?.remote ? "remote" : p.location?.hybrid ? "hybrid" : "onsite";
}

const SECTION_ORDER = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"];

/** A full posting from its detail. */
export function normalizeSrPosting(d: SrPostingDetail, companySlug: string): NormalizedJob {
  const { text, countryCodes } = locationOf(d);
  const sections = d.jobAd?.sections ?? {};
  const html = SECTION_ORDER.map((key) => sections[key])
    .filter((s) => s?.text?.trim())
    .map((s) => `${s!.title ? `<h3>${s!.title}</h3>` : ""}${s!.text}`)
    .join("");
  const url = d.postingUrl || `https://jobs.smartrecruiters.com/${encodeURIComponent(companySlug)}/${d.id}`;
  return {
    externalId: d.id,
    title: tidyTitle(d.name),
    descriptionHtml: cleanDescriptionHtml(html),
    department: d.department?.label?.trim() || d.function?.label?.trim() || null,
    employmentType: normalizeEmploymentType(d.typeOfEmployment?.label, d.typeOfEmployment?.id, d.name),
    workplaceType: workplaceOf(d),
    locationText: text,
    countryCodes,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    url,
    applyUrl: d.applyUrl || url,
    postedAt: toDate(d.releasedDate),
    language: d.language?.code?.slice(0, 2).toLowerCase() || null,
  };
}

/** A posting we already have: only what the list says, to keep it open. */
function keptPosting(p: SrListPosting): NormalizedJob {
  const { text, countryCodes } = locationOf(p);
  return {
    externalId: p.id,
    title: tidyTitle(p.name),
    descriptionHtml: "",
    department: null,
    employmentType: null,
    workplaceType: workplaceOf(p),
    locationText: text,
    countryCodes,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    url: "",
    applyUrl: "",
    postedAt: toDate(p.releasedDate),
    keepContent: true,
  };
}

export async function fetchSmartRecruitersBoard(slug: string, ctx: FetchContext): Promise<BoardResult> {
  const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings`;
  // The newest postings in our market, up to the per-board cap.
  const listed: SrListPosting[] = [];
  let companyName: string | null = null;
  for (let offset = 0; listed.length < env.JOBS_MAX_PER_BOARD; offset += PAGE) {
    const page = await fetchJson<{ totalFound?: number; content?: SrListPosting[] }>(`${base}?limit=${PAGE}&offset=${offset}`);
    const content = page.content ?? [];
    companyName ??= content[0]?.company?.name?.trim() || null;
    for (const p of content) if (isInMarket(locationOf(p).countryCodes)) listed.push(p);
    if (content.length < PAGE || offset + PAGE >= (page.totalFound ?? 0)) break;
  }
  const inScope = listed
    .sort((a, b) => (toDate(b.releasedDate)?.getTime() ?? 0) - (toDate(a.releasedDate)?.getTime() ?? 0))
    .slice(0, env.JOBS_MAX_PER_BOARD);

  const jobs: NormalizedJob[] = inScope.filter((p) => ctx.known.has(p.id)).map(keptPosting);
  const fresh = inScope.filter((p) => !ctx.known.has(p.id));
  const now = fresh.slice(0, DETAILS_PER_RUN);
  const deferredIds = fresh.slice(DETAILS_PER_RUN).map((p) => p.id);

  const queue = [...now];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      try {
        const detail = await fetchJson<SrPostingDetail>(`${base}/${encodeURIComponent(p.id)}`);
        if (detail.active === false || (detail.visibility && detail.visibility !== "PUBLIC")) continue;
        jobs.push(normalizeSrPosting({ ...p, ...detail }, slug));
      } catch {
        // One posting failing doesn't fail the board: try it again next run.
        deferredIds.push(p.id);
      }
    }
  };
  await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, worker));
  return { companyName, jobs, deferredIds };
}
