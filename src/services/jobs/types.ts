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
}

export type EmploymentType = "full_time" | "part_time" | "contract" | "internship" | "temporary";
export type WorkplaceType = "remote" | "hybrid" | "onsite" | "unknown";
export type SalaryPeriod = "year" | "month" | "hour";

// The job boards we poll. lever_eu is Lever's EU data region (api.eu.lever.co).
export const ATS_TYPES = ["greenhouse", "lever", "lever_eu", "ashby"] as const;
export type AtsType = (typeof ATS_TYPES)[number];

export interface BoardResult {
  // The company's name as the board states it, when it does (Greenhouse).
  companyName: string | null;
  jobs: NormalizedJob[];
}

/** A board answered with an HTTP error. 404 means the board doesn't exist (any more). */
export class BoardFetchError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
