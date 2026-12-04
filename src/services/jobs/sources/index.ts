import type { AtsType, BoardResult, FetchContext } from "../types";
import { fetchAshbyBoard } from "./ashby";
import { fetchGreenhouseBoard } from "./greenhouse";
import { fetchLeverBoard } from "./lever";
import { fetchSmartRecruitersBoard } from "./smartrecruiters";
import { fetchUsajobsBoard } from "./usajobs";
import { fetchWorkdayBoard } from "./workday";

export function fetchBoard(ats: AtsType, slug: string, ctx: FetchContext = { known: new Set() }): Promise<BoardResult> {
  switch (ats) {
    case "greenhouse":
      return fetchGreenhouseBoard(slug);
    case "lever":
      return fetchLeverBoard(slug, "global");
    case "lever_eu":
      return fetchLeverBoard(slug, "eu");
    case "ashby":
      return fetchAshbyBoard(slug);
    case "smartrecruiters":
      return fetchSmartRecruitersBoard(slug, ctx);
    case "usajobs":
      return fetchUsajobsBoard();
    case "workday":
      return fetchWorkdayBoard(slug, ctx);
  }
}

/** The Job.source for a board: Lever's two regions are one source. */
export function sourceOf(ats: AtsType): string {
  return ats === "lever_eu" ? "lever" : ats;
}
