import { cleanDescriptionHtml } from "../html";
import { countriesForJob, normalizeWorkplace, workplaceFromText } from "../location";
import type { BoardResult, NormalizedJob } from "../types";
import { fetchJson, normalizeEmploymentType, normalizeSalaryPeriod, tidyTitle, toDate, toInt } from "./common";

// Lever postings API: https://github.com/lever/postings-api
// Public, no key. EU-hosted accounts live on api.eu.lever.co.
export interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  country?: string | null;
  workplaceType?: string | null;
  categories?: { commitment?: string; department?: string; team?: string; location?: string; allLocations?: string[] };
  opening?: string;
  description?: string;
  descriptionBody?: string;
  lists?: { text?: string; content?: string }[];
  additional?: string;
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string } | null;
}

function descriptionOf(p: LeverPosting): string {
  // "description" already holds opening + body on most boards; the split
  // fields are only used when it's missing.
  const intro = p.description || [p.opening, p.descriptionBody].filter(Boolean).join("");
  // A list's content is usually bare <li> items, sometimes whole paragraphs.
  const lists = (p.lists ?? [])
    .map((l) => {
      const content = (l.content ?? "").trim();
      return `<h3>${l.text ?? ""}</h3>${content.startsWith("<li") ? `<ul>${content}</ul>` : content}`;
    })
    .join("");
  return intro + lists + (p.additional ?? "");
}

export function normalizeLeverPosting(p: LeverPosting): NormalizedJob {
  const locations = p.categories?.allLocations?.length ? p.categories.allLocations : [p.categories?.location];
  const locationText = locations.filter(Boolean).join(" · ") || null;
  const salary = p.salaryRange;
  return {
    externalId: p.id,
    title: tidyTitle(p.text),
    descriptionHtml: cleanDescriptionHtml(descriptionOf(p)),
    department: p.categories?.department?.trim() || p.categories?.team?.trim() || null,
    employmentType: normalizeEmploymentType(p.categories?.commitment, p.text),
    workplaceType: normalizeWorkplace(p.workplaceType) ?? workplaceFromText(locationText, p.text),
    locationText,
    countryCodes: countriesForJob(locations, [p.country]),
    salaryMin: toInt(salary?.min),
    salaryMax: toInt(salary?.max),
    salaryCurrency: salary?.currency?.toUpperCase() || null,
    salaryPeriod: normalizeSalaryPeriod(salary?.interval),
    url: p.hostedUrl,
    applyUrl: p.applyUrl || p.hostedUrl,
    postedAt: toDate(p.createdAt),
  };
}

export async function fetchLeverBoard(slug: string, region: "global" | "eu"): Promise<BoardResult> {
  const host = region === "eu" ? "api.eu.lever.co" : "api.lever.co";
  const postings = await fetchJson<LeverPosting[]>(`https://${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`);
  return { companyName: null, jobs: (Array.isArray(postings) ? postings : []).map(normalizeLeverPosting) };
}
