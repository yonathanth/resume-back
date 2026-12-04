import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client";
import { JOB_CATEGORIES, type JobCategory } from "./categories";

export interface JobSearch {
  q?: string;
  // A kind of work (see categories.ts): the title has one of its words.
  category?: JobCategory;
  // ISO country code, or "EU" for anywhere in Europe.
  country?: string;
  workplace?: ("remote" | "hybrid" | "onsite")[];
  employmentType?: ("full_time" | "part_time" | "contract" | "internship" | "temporary")[];
  postedWithinDays?: number;
  page: number;
  pageSize: number;
}

const EUROPE = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "GB", "IS", "NO", "LI", "CH"];

/**
 * The Job.countryCodes that count for the given places: a job open to
 * "anywhere" (WW), or "anywhere in Europe" (EU) for a European country, counts too.
 */
export function expandCountries(places: string[]): string[] {
  const codes = new Set<string>();
  for (const place of places) {
    const code = place.toUpperCase();
    codes.add(code);
    codes.add("WW");
    if (code === "EU") EUROPE.forEach((c) => codes.add(c));
    else if (EUROPE.includes(code)) codes.add("EU");
  }
  return [...codes];
}

// What the list shows per job; the description is only sent with the detail.
const LIST_SELECT = {
  id: true,
  title: true,
  companyName: true,
  department: true,
  employmentType: true,
  workplaceType: true,
  locationText: true,
  countryCodes: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  postedAt: true,
  firstSeenAt: true,
  language: true,
} satisfies Prisma.JobSelect;

export function buildJobWhere(search: Omit<JobSearch, "page" | "pageSize">): Prisma.JobWhereInput {
  const and: Prisma.JobWhereInput[] = [{ closedAt: null }];
  // Every word must appear in the title or the company name.
  for (const word of (search.q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    and.push({ OR: [{ title: { contains: word, mode: "insensitive" } }, { companyName: { contains: word, mode: "insensitive" } }] });
  }
  if (search.category) {
    and.push({ OR: JOB_CATEGORIES[search.category].map((term) => ({ title: { contains: term, mode: "insensitive" as const } })) });
  }
  if (search.country) and.push({ countryCodes: { hasSome: expandCountries([search.country]) } });
  if (search.workplace?.length) and.push({ workplaceType: { in: search.workplace } });
  if (search.employmentType?.length) and.push({ employmentType: { in: search.employmentType } });
  if (search.postedWithinDays) {
    const since = new Date(Date.now() - search.postedWithinDays * 24 * 60 * 60_000);
    and.push({ OR: [{ postedAt: { gte: since } }, { postedAt: null, firstSeenAt: { gte: since } }] });
  }
  return { AND: and };
}

export async function searchJobs(search: JobSearch) {
  const where = buildJobWhere(search);
  const [items, total] = await Promise.all([
    prisma.job.findMany({
      where,
      select: LIST_SELECT,
      orderBy: [{ postedAt: { sort: "desc", nulls: "last" } }, { firstSeenAt: "desc" }, { id: "asc" }],
      skip: (search.page - 1) * search.pageSize,
      take: search.pageSize,
    }),
    prisma.job.count({ where }),
  ]);
  return { items, total, page: search.page, pageSize: search.pageSize };
}

export function getJob(id: string) {
  return prisma.job.findUnique({
    where: { id },
    select: { ...LIST_SELECT, descriptionHtml: true, url: true, applyUrl: true, closedAt: true, source: true },
  });
}
