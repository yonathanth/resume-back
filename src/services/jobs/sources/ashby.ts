import { cleanDescriptionHtml } from "../html";
import { countriesForJob, normalizeWorkplace, workplaceFromText } from "../location";
import type { BoardResult, NormalizedJob } from "../types";
import { fetchJson, normalizeEmploymentType, normalizeSalaryPeriod, tidyTitle, toDate, toInt } from "./common";

// Ashby job posting API: https://developers.ashbyhq.com/docs/public-job-posting-api
// Public, no key.
interface AshbyAddress {
  postalAddress?: { addressCountry?: string; addressRegion?: string; addressLocality?: string };
}

export interface AshbyJob {
  id: string;
  title: string;
  department?: string;
  team?: string;
  employmentType?: string;
  location?: string;
  secondaryLocations?: { location?: string; address?: AshbyAddress }[];
  address?: AshbyAddress;
  isRemote?: boolean;
  workplaceType?: string | null;
  isListed?: boolean;
  publishedAt?: string;
  jobUrl: string;
  applyUrl?: string;
  descriptionHtml?: string;
  compensation?: {
    summaryComponents?: { compensationType?: string; interval?: string; currencyCode?: string | null; minValue?: number | null; maxValue?: number | null }[];
  };
}

export function normalizeAshbyJob(job: AshbyJob): NormalizedJob {
  const secondary = job.secondaryLocations ?? [];
  const locations = [job.location, ...secondary.map((s) => s.location)];
  const knownCountries = [job.address, ...secondary.map((s) => s.address)].map((a) => a?.postalAddress?.addressCountry);
  const salary = job.compensation?.summaryComponents?.find((c) => c.compensationType === "Salary");
  const workplace = normalizeWorkplace(job.workplaceType) ?? (job.isRemote ? "remote" : workplaceFromText(job.location, job.title));
  return {
    externalId: job.id,
    title: tidyTitle(job.title),
    descriptionHtml: cleanDescriptionHtml(job.descriptionHtml ?? ""),
    department: job.department?.trim() || job.team?.trim() || null,
    employmentType: normalizeEmploymentType(job.employmentType, job.title),
    workplaceType: workplace,
    locationText: locations.filter(Boolean).join(" · ") || null,
    countryCodes: countriesForJob(locations, knownCountries),
    salaryMin: toInt(salary?.minValue),
    salaryMax: toInt(salary?.maxValue),
    salaryCurrency: salary?.currencyCode?.toUpperCase() || null,
    salaryPeriod: normalizeSalaryPeriod(salary?.interval),
    url: job.jobUrl,
    applyUrl: job.applyUrl || job.jobUrl,
    postedAt: toDate(job.publishedAt),
  };
}

export async function fetchAshbyBoard(slug: string): Promise<BoardResult> {
  const data = await fetchJson<{ jobs?: AshbyJob[] }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`);
  // Unlisted jobs are meant to be reached by direct link only.
  const jobs = (data.jobs ?? []).filter((j) => j.isListed !== false);
  return { companyName: null, jobs: jobs.map(normalizeAshbyJob) };
}
