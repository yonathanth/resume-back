import { env } from "../../../config/env";
import { escapeHtml } from "../../email/templates";
import { cleanDescriptionHtml } from "../html";
import { countriesForJob } from "../location";
import { BoardFetchError, type BoardResult, type NormalizedJob, type SalaryPeriod } from "../types";
import { normalizeEmploymentType, tidyTitle, toDate, toInt } from "./common";

// USAJOBS Search API (US federal jobs): https://developer.usajobs.gov/api-reference/get-api-search
// Needs USAJOBS_API_KEY and the email it was issued to (sent as User-Agent).
// Every announcement comes with its details, so one paged search is enough.
// Applying always happens on USAJOBS.gov (ApplyURI / PositionURI).

const PAGE = 500;

interface UsajobsDescriptor {
  PositionID?: string;
  PositionTitle?: string;
  PositionURI?: string;
  ApplyURI?: string[];
  PositionLocationDisplay?: string;
  PositionLocation?: { LocationName?: string; CountryCode?: string; CityName?: string }[];
  OrganizationName?: string;
  DepartmentName?: string;
  PositionSchedule?: { Name?: string; Code?: string }[];
  PositionOfferingType?: { Name?: string }[];
  QualificationSummary?: string;
  PositionRemuneration?: { MinimumRange?: string; MaximumRange?: string; RateIntervalCode?: string }[];
  PublicationStartDate?: string;
  UserArea?: {
    Details?: {
      JobSummary?: string;
      MajorDuties?: string[] | string;
      Education?: string;
      Requirements?: string;
      KeyRequirements?: string[];
      TeleworkEligible?: boolean;
      RemoteIndicator?: boolean;
    };
  };
}

export interface UsajobsItem {
  MatchedObjectId?: string;
  MatchedObjectDescriptor?: UsajobsDescriptor;
}

// USAJOBS schedule codes, for announcements that leave the name blank.
const SCHEDULE_CODES: Record<string, string> = { "1": "Full-time", "2": "Part-time", "4": "Temporary", "5": "Part-time" };

/** "PA" / "Per Year" → year, "PH" / "Per Hour" → hour. */
export function usajobsPeriod(code: string | undefined): SalaryPeriod | null {
  const c = (code ?? "").toLowerCase();
  if (c === "pa" || c.includes("year") || c.includes("annum")) return "year";
  if (c === "ph" || c.includes("hour")) return "hour";
  if (c === "pm" || c.includes("month")) return "month";
  return null;
}

const paragraphs = (text: string) =>
  text
    .split(/\n{2,}|\r\n\r\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br />")}</p>`)
    .join("");

export function normalizeUsajobsItem(item: UsajobsItem): NormalizedJob | null {
  const d = item.MatchedObjectDescriptor;
  const id = d?.PositionID || item.MatchedObjectId;
  if (!d || !id || !d.PositionTitle || !d.PositionURI) return null;
  const details = d.UserArea?.Details ?? {};
  const duties = Array.isArray(details.MajorDuties) ? details.MajorDuties : details.MajorDuties ? [details.MajorDuties] : [];
  const keyReqs = details.KeyRequirements ?? [];
  const sections: [string, string][] = [
    ["Summary", details.JobSummary ? paragraphs(details.JobSummary) : ""],
    ["Duties", duties.length ? `<ul>${duties.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : ""],
    ["Key requirements", keyReqs.length ? `<ul>${keyReqs.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : ""],
    ["Qualifications", d.QualificationSummary ? paragraphs(d.QualificationSummary) : ""],
    ["Education", details.Education ? paragraphs(details.Education) : ""],
  ];
  const html = sections.filter(([, body]) => body).map(([title, body]) => `<h3>${title}</h3>${body}`).join("");
  const pay = d.PositionRemuneration?.[0];
  const locations = (d.PositionLocation ?? []).map((l) => l.LocationName);
  const locationText = d.PositionLocationDisplay?.trim() || locations.filter(Boolean).join(" · ") || null;
  const agency = [d.OrganizationName, d.DepartmentName].filter(Boolean);
  // Federal jobs are in the US unless their locations say otherwise (a few are abroad).
  const found = countriesForJob([locationText, ...locations], (d.PositionLocation ?? []).map((l) => l.CountryCode));
  const countryCodes = found.length ? found : ["US"];
  return {
    externalId: String(id),
    title: tidyTitle(d.PositionTitle),
    descriptionHtml: cleanDescriptionHtml(html),
    department: d.DepartmentName?.trim() || null,
    employmentType: normalizeEmploymentType(
      d.PositionSchedule?.[0]?.Name || SCHEDULE_CODES[d.PositionSchedule?.[0]?.Code ?? ""],
      d.PositionOfferingType?.[0]?.Name,
      d.PositionTitle,
    ),
    workplaceType: details.RemoteIndicator ? "remote" : details.TeleworkEligible ? "hybrid" : "onsite",
    locationText,
    countryCodes,
    salaryMin: toInt(pay?.MinimumRange),
    salaryMax: toInt(pay?.MaximumRange),
    salaryCurrency: pay ? "USD" : null,
    salaryPeriod: usajobsPeriod(pay?.RateIntervalCode),
    url: d.PositionURI,
    applyUrl: d.ApplyURI?.[0] || d.PositionURI,
    postedAt: toDate(d.PublicationStartDate),
    language: "en",
    companyName: (agency[0] ?? "US Federal Government").trim(),
  };
}

export function isUsajobsConfigured(): boolean {
  return Boolean(env.USAJOBS_API_KEY && env.USAJOBS_EMAIL);
}

export async function fetchUsajobsBoard(): Promise<BoardResult> {
  if (!isUsajobsConfigured()) throw new BoardFetchError(401, "USAJOBS_API_KEY / USAJOBS_EMAIL not set");
  const jobs: NormalizedJob[] = [];
  for (let page = 1; jobs.length < env.JOBS_MAX_PER_BOARD; page++) {
    const url = `https://data.usajobs.gov/api/search?ResultsPerPage=${PAGE}&Page=${page}&SortField=opendate&SortDirection=Desc`;
    const res = await fetch(url, {
      headers: { Host: "data.usajobs.gov", "User-Agent": env.USAJOBS_EMAIL!, "Authorization-Key": env.USAJOBS_API_KEY! },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new BoardFetchError(res.status, `${res.status} ${res.statusText} from data.usajobs.gov`);
    const body = (await res.json()) as { SearchResult?: { SearchResultItems?: UsajobsItem[]; SearchResultCountAll?: number } };
    const items = body.SearchResult?.SearchResultItems ?? [];
    for (const item of items) {
      const job = normalizeUsajobsItem(item);
      if (job) jobs.push(job);
    }
    if (items.length < PAGE || page * PAGE >= (body.SearchResult?.SearchResultCountAll ?? 0)) break;
  }
  return { companyName: "USAJOBS", jobs: jobs.slice(0, env.JOBS_MAX_PER_BOARD) };
}
