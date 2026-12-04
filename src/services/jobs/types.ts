// One job as every source adapter hands it to ingestion, already cleaned:
// safe HTML, normalized employment / workplace types, country codes.
export interface NormalizedJob {
  externalId: string;
  title: string;
  descriptionHtml: string;
  department: string | null;
  employmentType: EmploymentType | null;
  workplaceType: WorkplaceType;
  locationText: string | null;
  countryCodes: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: SalaryPeriod | null;
  url: string;
  applyUrl: string;
  postedAt: Date | null;
  /** ISO 639-1 when the source says; otherwise ingestion detects it from the text. */
  language?: string | null;
  /** The employer, for sources that list many (USAJOBS); else the board's company. */
  companyName?: string;
  /**
   * Already stored and its details weren't fetched again (sources that need a
   * call per job): keep what we have, it's just still open.
   */
  keepContent?: boolean;
}

export type EmploymentType = "full_time" | "part_time" | "contract" | "internship" | "temporary";
export type WorkplaceType = "remote" | "hybrid" | "onsite" | "unknown";
export type SalaryPeriod = "year" | "month" | "hour";

// The boards we poll. lever_eu is Lever's EU data region (api.eu.lever.co).
// usajobs is one "board" holding every US federal announcement. workday
// boards are "<tenant>.<wdN>/<site>" (sources/workday.ts).
export const ATS_TYPES = ["greenhouse", "lever", "lever_eu", "ashby", "smartrecruiters", "usajobs", "workday"] as const;
export type AtsType = (typeof ATS_TYPES)[number];

export interface BoardResult {
  // The company's name as the board states it, when it does (Greenhouse).
  companyName: string | null;
  jobs: NormalizedJob[];
  /**
   * Jobs the board lists that weren't fetched this run (a per-run cap on
   * detail calls): still open, picked up on a later run. Never closed for
   * being missing from `jobs`.
   */
  deferredIds?: string[];
}

/** What ingestion tells an adapter before it fetches. */
export interface FetchContext {
  /** externalIds already stored for this board: sources with a call per job skip their details. */
  known: Set<string>;
}

/** A board answered with an HTTP error. 404 means the board doesn't exist (any more). */
export class BoardFetchError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
