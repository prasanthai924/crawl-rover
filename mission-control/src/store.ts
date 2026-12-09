// Patrol storage: one JSON file per patrol under data/patrols/rover-{n}/.
// Plain files keep it easy to inspect and back up; move to SQLite when the history gets long.

import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { PatrolMessage } from "./types.ts";

export class Store {
  constructor(readonly dir = process.env.CRAWL_DATA ?? "data") {}

  savePatrol(m: PatrolMessage): string {
    const d = join(this.dir, "patrols", `rover-${m.rover}`);
    mkdirSync(d, { recursive: true });
    const file = join(d, `${m.started.slice(0, 10)}-p${String(m.patrol).padStart(4, "0")}.json`);
    writeFileSync(file, JSON.stringify(m));
    return file;
  }

  /** All stored patrols, oldest first. */
  patrols(rover?: number): PatrolMessage[] {
    const root = join(this.dir, "patrols");
    if (!existsSync(root)) return [];
    const out: PatrolMessage[] = [];
    for (const r of readdirSync(root)) {
      if (rover !== undefined && r !== `rover-${rover}`) continue;
      for (const f of readdirSync(join(root, r))) {
        if (f.endsWith(".json")) out.push(JSON.parse(readFileSync(join(root, r, f), "utf8")));
      }
    }
    return out.sort((a, b) => a.started.localeCompare(b.started));
  }

  saveReport(week: string, files: Record<string, string>): string {
    const d = join(this.dir, "reports", week);
    mkdirSync(d, { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), body);
    return d;
  }

  appendLog(line: string): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, "events.log"), line + "\n", { flag: "a" });
  }
}

/** ISO week label, e.g. "2026-W49", for a date. */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
