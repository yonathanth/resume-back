import { cleanDescriptionHtml, decodeEntities } from "../html";
import { countriesForJob, normalizeWorkplace, workplaceFromText } from "../location";
import type { BoardResult, NormalizedJob } from "../types";
import { fetchJson, normalizeEmploymentType, tidyTitle, toDate } from "./common";

// Greenhouse job board API: https://developers.greenhouse.io/job-board.html
// Public, no key. content=true includes the description (entity-escaped HTML).
export interface GreenhouseJob {
  id: number;
  title: string;
  absolute_url: string;
  content?: string;
  company_name?: string;
  location?: { name?: string };
  offices?: { name?: string; location?: string | null }[];
  departments?: { name?: string }[];
  metadata?: { name?: string; value?: unknown }[] | null;
  first_published?: string;
  updated_at?: string;
}

function metadataValue(job: GreenhouseJob, pattern: RegExp): string | null {
  const field = job.metadata?.find((m) => m.name && pattern.test(m.name));
  const value = field?.value;
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export function normalizeGreenhouseJob(job: GreenhouseJob): NormalizedJob {
  const locationText = job.location?.name?.trim() || null;
  const officeLocations = (job.offices ?? []).map((o) => o.location || o.name);
  const workplace =
    normalizeWorkplace(metadataValue(job, /workplace|remote|location type/i)) ?? workplaceFromText(locationText, job.title);
  return {
    externalId: String(job.id),
    title: tidyTitle(job.title),
    descriptionHtml: cleanDescriptionHtml(decodeEntities(job.content ?? "")),
    department: job.departments?.[0]?.name?.trim() || null,
    employmentType: normalizeEmploymentType(metadataValue(job, /employment|job type|contract type|time type/i), job.title),
    workplaceType: workplace,
    locationText,
    countryCodes: countriesForJob([locationText, ...officeLocations]),
    // The list endpoint carries no pay ranges (they need a call per job).
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    url: job.absolute_url,
    applyUrl: job.absolute_url,
    postedAt: toDate(job.first_published) ?? toDate(job.updated_at),
  };
}

export async function fetchGreenhouseBoard(slug: string): Promise<BoardResult> {
  const data = await fetchJson<{ jobs?: GreenhouseJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
  const jobs = data.jobs ?? [];
  return { companyName: jobs[0]?.company_name?.trim() || null, jobs: jobs.map(normalizeGreenhouseJob) };
}
