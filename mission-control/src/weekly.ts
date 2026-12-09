// The weekly job: analyse the week's patrols, get the report written, save the page, tell Home Assistant.

import { weeklySummary } from "./analysis.ts";
import { renderIndex, renderPage } from "./page.ts";
import { writeReport } from "./report.ts";
import { isoWeek, type Store } from "./store.ts";
import type { PatrolMessage, WeeklySummary } from "./types.ts";

export interface WeeklyResult {
  summary: WeeklySummary;
  reportText: string;
  reportSource: "claude" | "template";
  dir: string;
}

export function weeksWithData(patrols: PatrolMessage[]): string[] {
  return [...new Set(patrols.map((p) => isoWeek(new Date(p.started))))].sort();
}

/**
 * Builds the report for one week (default: the latest week with data).
 * `all` rebuilds every week in order, so each page's trend chart has its history.
 */
export async function runWeekly(
  store: Store,
  opts: { week?: string; all?: boolean; apiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<WeeklyResult[]> {
  const patrols = store.patrols();
  const weeks = weeksWithData(patrols);
  if (weeks.length === 0) throw new Error(`No patrols stored in ${store.dir}/patrols yet`);
  const targets = opts.all ? weeks : [opts.week ?? weeks[weeks.length - 1]!];

  const history: WeeklySummary[] = [];
  const results: WeeklyResult[] = [];
  for (const week of weeks) {
    const upTo = patrols.filter((p) => isoWeek(new Date(p.started)) <= week);
    const summary = weeklySummary(week, upTo);
    if (targets.includes(week)) {
      const report = await writeReport(summary, { apiKey: opts.apiKey, fetchImpl: opts.fetchImpl });
      const byTime = upTo.filter((p) => isoWeek(new Date(p.started)) === week);
      const latest = new Map<number, PatrolMessage>();
      for (const p of byTime) latest.set(p.section, p);
      const html = renderPage({
        summary,
        reportText: report.text,
        reportSource: report.source,
        reportNote: report.note,
        patrols: latest,
        history: [...history],
      });
      const dir = store.saveReport(week, {
        "index.html": html,
        "summary.json": JSON.stringify(summary, null, 2),
        "report.txt": report.text + "\n",
      });
      results.push({ summary, reportText: report.text, reportSource: report.source, dir });
    }
    history.push(summary);
  }
  store.saveReport("", { "index.html": renderIndex(history) });
  return results;
}

/** Compact status for Home Assistant: one small JSON message on crawl/report. */
export function haPayload(r: WeeklyResult) {
  return {
    week: r.summary.week,
    overall: r.summary.overall,
    sections: Object.fromEntries(
      r.summary.sections.map((s) => [
        `section_${s.section}`,
        { status: s.status, min_margin_c: s.minMarginC, findings: s.findings.length, battery_v: s.battery },
      ]),
    ),
    // Home Assistant state attributes are capped, so the text is trimmed.
    report: r.reportText.slice(0, 1000),
  };
}
