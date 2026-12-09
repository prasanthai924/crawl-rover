// The weekly analysis. Plain, deterministic math decides what is unusual; Claude only explains it.
//
// Per section: bin the latest patrol into a 25 cm grid, then flag
//   wet            the water probe read wet (2+ readings = confirmed)
//   condensation   surface is less than 3 °C above the dew point
//   cold_spot      surface well below the section's median (damp concrete is cooled by evaporation)
//   drifting       a spot's dew margin dropped versus its own average over the last 4 weeks
// and group neighbouring flagged cells into areas.

import type { Reading } from "../../core/src/types.ts";
import { isoWeek } from "./store.ts";
import type { Cell, Finding, PatrolMessage, SectionSummary, Status, WeeklySummary } from "./types.ts";

export const RULES = {
  cellCm: 25,
  /** Dew margin under this is a condensation risk (blueprint: about 3 °C). */
  riskMarginC: 3,
  /** Dew margin under this is serious. */
  severeMarginC: 1,
  /** Surface this far below the section median is a cold spot. */
  coldSpotC: 1.5,
  /**
   * A spot whose dew margin fell this much below its own baseline is drifting.
   * 1.0 °C caught a simulated seep 1-2 weeks after it started, with no false alarms in 15
   * leak-free simulated months. Real concrete is noisier: revisit after a few real patrols.
   */
  driftC: 1.0,
  /** Wet readings in one patrol that confirm water (one alone could be dust or a film). */
  wetConfirm: 2,
  baselineWeeks: 4,
  /** A cell needs this many past weeks to have a baseline. */
  minBaselineWeeks: 2,
};

const key = (cx: number, cy: number) => `${cx},${cy}`;

export function gridCells(readings: readonly Reading[], cellCm = RULES.cellCm): Map<string, Cell> {
  const acc = new Map<string, { cx: number; cy: number; n: number; s: number; d: number; wet: number }>();
  for (const r of readings) {
    const cx = Math.floor(r.x / cellCm);
    const cy = Math.floor(r.y / cellCm);
    const k = key(cx, cy);
    const a = acc.get(k) ?? { cx, cy, n: 0, s: 0, d: 0, wet: 0 };
    a.n++;
    a.s += r.surface_c;
    a.d += r.dew_c;
    if (r.wet) a.wet++;
    acc.set(k, a);
  }
  const out = new Map<string, Cell>();
  for (const [k, a] of acc) {
    const surfaceC = a.s / a.n;
    const dewC = a.d / a.n;
    out.set(k, { cx: a.cx, cy: a.cy, n: a.n, surfaceC, dewC, marginC: surfaceC - dewC, wet: a.wet });
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Groups flagged cells into areas of touching cells (including diagonals). */
function cluster(keys: string[]): string[][] {
  const left = new Set(keys);
  const groups: string[][] = [];
  for (const start of keys) {
    if (!left.has(start)) continue;
    left.delete(start);
    const group = [start];
    for (let i = 0; i < group.length; i++) {
      const [cx, cy] = group[i]!.split(",").map(Number) as [number, number];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const k = key(cx + dx, cy + dy);
          if (left.has(k)) {
            left.delete(k);
            group.push(k);
          }
        }
    }
    groups.push(group);
  }
  return groups;
}

function area(
  kind: Finding["kind"],
  group: string[],
  cells: Map<string, Cell>,
  value: (c: Cell) => number,
  worst: "min" | "max",
  detail: (v: number) => string,
): Finding {
  const cs = group.map((k) => cells.get(k)!);
  const vals = cs.map(value);
  const v = worst === "min" ? Math.min(...vals) : Math.max(...vals);
  const half = RULES.cellCm / 2;
  return {
    kind,
    x: Math.round(cs.reduce((s, c) => s + c.cx * RULES.cellCm + half, 0) / cs.length),
    y: Math.round(cs.reduce((s, c) => s + c.cy * RULES.cellCm + half, 0) / cs.length),
    cells: cs.length,
    value: Math.round(v * 10) / 10,
    detail: detail(v),
  };
}

/** Analyses one section's patrol for a week, against that rover's previous patrols. */
export function analyseSection(
  section: number,
  rover: number,
  week: string,
  patrol: PatrolMessage | undefined,
  history: PatrolMessage[],
): SectionSummary {
  const base: SectionSummary = {
    section,
    rover,
    week,
    patrolCompleted: false,
    patrolNo: patrol?.patrol ?? null,
    battery: patrol?.summary.batteryV ?? null,
    faults: patrol?.summary.faults ?? [],
    readings: patrol?.readings.length ?? 0,
    medianSurfaceC: null,
    minMarginC: null,
    status: "watch",
    findings: [],
    baselineWeeks: 0,
  };
  if (!patrol || patrol.readings.length === 0) {
    base.faults = [...base.faults, patrol ? "no_readings" : "no_patrol_this_week"];
    return base;
  }

  const cells = gridCells(patrol.readings);
  const all = [...cells.values()];
  const med = median(all.map((c) => c.surfaceC));
  base.patrolCompleted = !patrol.summary.faults.some((f) => f === "stuck" || f === "lost_home");
  base.medianSurfaceC = Math.round(med * 10) / 10;
  base.minMarginC = Math.round(Math.min(...all.map((c) => c.marginC)) * 10) / 10;

  const findings: Finding[] = [];
  const flagged = (pred: (c: Cell) => boolean) => [...cells].filter(([, c]) => pred(c)).map(([k]) => k);

  for (const g of cluster(flagged((c) => c.wet > 0))) {
    findings.push(area("wet", g, cells, (c) => c.wet, "max", () => {
      const n = g.reduce((s, k) => s + cells.get(k)!.wet, 0);
      return `${n} wet probe reading${n === 1 ? "" : "s"}`;
    }));
  }
  for (const g of cluster(flagged((c) => c.marginC < RULES.riskMarginC))) {
    findings.push(area("condensation_risk", g, cells, (c) => c.marginC, "min", (v) => `surface only ${v.toFixed(1)} °C above dew point`));
  }
  for (const g of cluster(flagged((c) => c.surfaceC < med - RULES.coldSpotC))) {
    findings.push(area("cold_spot", g, cells, (c) => c.surfaceC - med, "min", (v) => `${(-v).toFixed(1)} °C colder than the section median`));
  }

  // Trend against each cell's own recent past.
  const past = history.slice(-RULES.baselineWeeks).map((p) => gridCells(p.readings));
  base.baselineWeeks = past.length;
  if (past.length >= RULES.minBaselineWeeks) {
    const drop = new Map<string, number>();
    for (const [k, c] of cells) {
      const prior = past.map((m) => m.get(k)?.marginC).filter((v): v is number => v !== undefined);
      if (prior.length < RULES.minBaselineWeeks) continue;
      const avg = prior.reduce((a, b) => a + b, 0) / prior.length;
      if (avg - c.marginC >= RULES.driftC) drop.set(k, avg - c.marginC);
    }
    for (const g of cluster([...drop.keys()])) {
      const cellsWithDrop = new Map(g.map((k) => [k, { ...cells.get(k)!, marginC: drop.get(k)! }]));
      findings.push(area("drifting", g, cellsWithDrop, (c) => c.marginC, "max", (v) => `dew margin ${v.toFixed(1)} °C lower than its ${past.length}-week average`));
    }
  }

  // Ignore single-cell noise for the softer signals.
  base.findings = findings
    .filter((f) => f.kind === "wet" || f.cells >= 2)
    .sort((a, b) => severity(b) - severity(a))
    .slice(0, 6);

  const wetReadings = patrol.readings.filter((r) => r.wet).length;
  const severe = base.findings.some((f) => f.kind === "condensation_risk" && f.value < RULES.severeMarginC);
  let status: Status = "all_clear";
  if (base.findings.length > 0 || !base.patrolCompleted || base.faults.length > 0) status = "watch";
  if (wetReadings >= RULES.wetConfirm || severe) status = "act_now";
  base.status = status;
  return base;
}

function severity(f: Finding): number {
  const rank = { wet: 4, condensation_risk: 3, drifting: 2, cold_spot: 1 }[f.kind];
  return rank * 100 + f.cells;
}

/** Builds the weekly summary for every section that has a rover, for the given ISO week. */
export function weeklySummary(week: string, patrols: PatrolMessage[], now = new Date()): WeeklySummary {
  const bySection = new Map<number, PatrolMessage[]>();
  for (const p of patrols) {
    const list = bySection.get(p.section) ?? [];
    list.push(p);
    bySection.set(p.section, list);
  }
  const sections: SectionSummary[] = [];
  for (const [section, list] of [...bySection].sort((a, b) => a[0] - b[0])) {
    const sorted = list.sort((a, b) => a.started.localeCompare(b.started));
    const thisWeek = sorted.filter((p) => isoWeek(new Date(p.started)) === week);
    const before = sorted.filter((p) => isoWeek(new Date(p.started)) < week);
    const latest = thisWeek[thisWeek.length - 1];
    sections.push(analyseSection(section, latest?.rover ?? sorted[0]!.rover, week, latest, before));
  }
  const order: Status[] = ["all_clear", "watch", "act_now"];
  const overall = sections.reduce<Status>((w, s) => (order.indexOf(s.status) > order.indexOf(w) ? s.status : w), "all_clear");
  return { week, generated: now.toISOString(), sections, overall };
}
