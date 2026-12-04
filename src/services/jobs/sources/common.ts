import { createHash } from "node:crypto";
import { stripEmoji } from "../html";
import { env } from "../../../config/env";
import { BoardFetchError, type EmploymentType, type NormalizedJob, type SalaryPeriod } from "../types";

const FETCH_TIMEOUT_MS = 30_000;

export async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": env.JOBS_USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new BoardFetchError(res.status, `${res.status} ${res.statusText} from ${new URL(url).host}`);
  return (await res.json()) as T;
}

// Whole words only: "intern" but not "International" or "Internal".
const INTERNSHIP = /\b(interns?|internships?|werkstudent(in)?|working student|apprentices?|apprenticeships?|trainees?|praktikum|praktikant(in)?|stagiaire|alternan(ce|t))\b/i;

export function normalizeEmploymentType(...values: (string | null | undefined)[]): EmploymentType | null {
  // An internship anywhere (often only the title says so) beats a generic "Full-time" label.
  if (values.some((value) => INTERNSHIP.test(value ?? ""))) return "internship";
  const all = values.map((value) => (value ?? "").toLowerCase().replace(/[^a-z]/g, ""));
  for (const v of all) {
    if (!v) continue;
    if (v.includes("parttime")) return "part_time";
    if (v.includes("temp") || v.includes("seasonal") || v.includes("fixedterm")) return "temporary";
    if (v.includes("contract") || v.includes("freelance")) return "contract";
    if (v.includes("fulltime") || v.includes("permanent") || v.includes("regular")) return "full_time";
  }
  return null;
}

export function normalizeSalaryPeriod(value: string | null | undefined): SalaryPeriod | null {
  const v = (value ?? "").toLowerCase();
  if (v.includes("year") || v.includes("annual")) return "year";
  if (v.includes("month")) return "month";
  if (v.includes("hour")) return "hour";
  return null;
}

export function toInt(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function toDate(value: unknown): Date | null {
  if (value == null || value === "") return null;
  const d = new Date(value as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function tidyTitle(title: string): string {
  return stripEmoji(title).replace(/\s+/g, " ").trim();
}

/** Changes whenever something we show about the job changes. */
export function jobContentHash(job: NormalizedJob): string {
  const { title, descriptionHtml, department, employmentType, workplaceType, locationText, countryCodes, salaryMin, salaryMax, salaryCurrency, salaryPeriod, url, applyUrl } = job;
  return createHash("sha256")
    .update(JSON.stringify([title, descriptionHtml, department, employmentType, workplaceType, locationText, countryCodes, salaryMin, salaryMax, salaryCurrency, salaryPeriod, url, applyUrl]))
    .digest("hex")
    .slice(0, 32);
}
