import type { PatrolSummary, Reading } from "../../core/src/types.ts";

/** What the relay publishes on crawl/rover/{n}/patrol: one message per finished patrol. */
export interface PatrolMessage {
  rover: number;
  patrol: number;
  /** ISO time the patrol started. */
  started: string;
  /** Which crawl space section this rover patrols (1-3). */
  section: number;
  summary: PatrolSummary;
  readings: Reading[];
}

export type Status = "all_clear" | "watch" | "act_now";

/** One 25 cm grid cell, averaged over a patrol's readings that fell inside it. */
export interface Cell {
  /** Cell index: cx * cellCm = x of the cell's left edge, cm from the home corner. */
  cx: number;
  cy: number;
  n: number;
  surfaceC: number;
  dewC: number;
  /** surface - dew point. Under 3 °C means condensation risk. */
  marginC: number;
  wet: number;
}

export interface Finding {
  kind: "wet" | "condensation_risk" | "cold_spot" | "drifting";
  /** Centre of the affected area, cm from the home corner. */
  x: number;
  y: number;
  /** Number of 25 cm cells in this area. */
  cells: number;
  /** The worst value in the area: margin °C, surface delta °C, wet readings, or margin drop °C. */
  value: number;
  detail: string;
}

export interface SectionSummary {
  section: number;
  rover: number;
  week: string;
  patrolCompleted: boolean;
  patrolNo: number | null;
  battery: number | null;
  faults: string[];
  readings: number;
  medianSurfaceC: number | null;
  minMarginC: number | null;
  status: Status;
  findings: Finding[];
  /** Weeks of history the trend baseline used (0-4). */
  baselineWeeks: number;
}

export interface WeeklySummary {
  week: string;
  generated: string;
  sections: SectionSummary[];
  overall: Status;
}
