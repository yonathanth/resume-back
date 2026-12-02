import type { AtsType, BoardResult } from "../types";
import { fetchAshbyBoard } from "./ashby";
import { fetchGreenhouseBoard } from "./greenhouse";
import { fetchLeverBoard } from "./lever";

export function fetchBoard(ats: AtsType, slug: string): Promise<BoardResult> {
  switch (ats) {
    case "greenhouse":
      return fetchGreenhouseBoard(slug);
    case "lever":
      return fetchLeverBoard(slug, "global");
    case "lever_eu":
      return fetchLeverBoard(slug, "eu");
    case "ashby":
      return fetchAshbyBoard(slug);
  }
}

/** The Job.source for a board: Lever's two regions are one source. */
export function sourceOf(ats: AtsType): string {
  return ats === "lever_eu" ? "lever" : ats;
}
