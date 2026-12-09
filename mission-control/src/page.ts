// Renders a weekly report as one self-contained HTML page: status, the report text, a dew-margin
// map per section with the flagged areas, and how each section has trended week by week.

import { gridCells, RULES } from "./analysis.ts";
import type { PatrolMessage, SectionSummary, Status, WeeklySummary } from "./types.ts";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const STATUS: Record<Status, { label: string; color: string }> = {
  all_clear: { label: "All clear", color: "#15803d" },
  watch: { label: "Watch", color: "#b45309" },
  act_now: { label: "Act now", color: "#b91c1c" },
};

/** Dew margin colour: red at or below 1 °C, through amber at 3 °C, to green from 6 °C. */
function marginColor(m: number): string {
  const stops: Array<[number, [number, number, number]]> = [
    [1, [185, 28, 28]],
    [3, [217, 119, 6]],
    [4.5, [202, 180, 60]],
    [6, [74, 160, 90]],
  ];
  if (m <= stops[0]![0]) return `rgb(${stops[0]![1].join(",")})`;
  for (let i = 1; i < stops.length; i++) {
    const [b, cb] = stops[i]!;
    const [a, ca] = stops[i - 1]!;
    if (m <= b) {
      const t = (m - a) / (b - a);
      return `rgb(${ca.map((v, j) => Math.round(v + (cb[j]! - v) * t)).join(",")})`;
    }
  }
  return `rgb(${stops[stops.length - 1]![1].join(",")})`;
}

function mapSvg(patrol: PatrolMessage, s: SectionSummary): string {
  const cells = [...gridCells(patrol.readings).values()];
  const cm = RULES.cellCm;
  const maxX = Math.max(...cells.map((c) => (c.cx + 1) * cm)) + cm;
  const maxY = Math.max(...cells.map((c) => (c.cy + 1) * cm)) + cm;
  const W = 640;
  const k = W / maxX;
  const H = Math.round(maxY * k);
  const px = (x: number) => x * k;
  const py = (y: number) => H - y * k;
  const rects = cells
    .map((c) => `<rect x="${px(c.cx * cm).toFixed(1)}" y="${py((c.cy + 1) * cm).toFixed(1)}" width="${(cm * k).toFixed(1)}" height="${(cm * k).toFixed(1)}" fill="${marginColor(c.marginC)}"><title>${(c.cx * cm)}–${(c.cx + 1) * cm} cm, ${(c.cy * cm)}–${(c.cy + 1) * cm} cm: margin ${c.marginC.toFixed(1)} °C, surface ${c.surfaceC.toFixed(1)} °C${c.wet ? `, ${c.wet} wet` : ""}</title></rect>`)
    .join("");
  const wet = cells
    .filter((c) => c.wet > 0)
    .map((c) => `<circle cx="${px(c.cx * cm + cm / 2)}" cy="${py(c.cy * cm + cm / 2)}" r="${(cm * k) / 1.4}" fill="none" stroke="#0e7490" stroke-width="2.5"/>`)
    .join("");
  // Numbered markers; nudge any that would sit on top of an earlier one, with a leader line back.
  const placed: Array<[number, number]> = [];
  const marks = s.findings
    .map((f, i) => {
      const ax = px(f.x);
      const ay = py(f.y);
      let mx = ax;
      let my = ay;
      // Try spots above the point first (the floor edge is usually below), then further out.
      const angles = [-90, -135, -45, -180, 0];
      for (let step = 0; placed.some(([x, y]) => Math.hypot(x - mx, y - my) < 24) && step < 15; step++) {
        const ang = (angles[step % angles.length]! * Math.PI) / 180;
        const dist = 28 * (1 + Math.floor(step / angles.length));
        mx = Math.min(Math.max(ax + Math.cos(ang) * dist, 12), W - 12);
        my = Math.min(Math.max(ay + Math.sin(ang) * dist, 12), H - 12);
      }
      placed.push([mx, my]);
      const leader = mx !== ax || my !== ay ? `<line x1="${ax}" y1="${ay}" x2="${mx}" y2="${my}" stroke="#111827" stroke-width="1.5"/>` : "";
      return `<g>${leader}<circle cx="${mx}" cy="${my}" r="11" fill="#111827" fill-opacity=".9" stroke="#fff" stroke-width="1.5"/><text x="${mx}" y="${my + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">${i + 1}</text></g>`;
    })
    .join("");
  return `<svg viewBox="-4 -4 ${W + 8} ${H + 8}" role="img" aria-label="Dew margin map, section ${s.section}">
  <rect x="0" y="0" width="${W}" height="${H}" fill="none" stroke="#9ca3af" stroke-dasharray="4 4"/>
  ${rects}${wet}${marks}
  <text x="4" y="${H - 6}" font-size="11" fill="#6b7280">home corner</text>
</svg>`;
}

function trendSvg(points: Array<{ week: string; min: number | null; status: Status }>): string {
  const W = 640;
  const H = 150;
  const pad = { l: 34, r: 10, t: 10, b: 26 };
  const vals = points.map((p) => p.min).filter((v): v is number => v !== null);
  const hi = Math.max(8, ...vals);
  const lo = Math.min(0, ...vals);
  const x = (i: number) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (v: number) => pad.t + ((hi - v) * (H - pad.t - pad.b)) / (hi - lo);
  const line = points
    .map((p, i) => (p.min === null ? null : `${x(i).toFixed(1)},${y(p.min).toFixed(1)}`))
    .filter(Boolean)
    .join(" ");
  const dots = points
    .map((p, i) => (p.min === null ? "" : `<circle cx="${x(i)}" cy="${y(p.min)}" r="5" fill="${STATUS[p.status].color}"><title>${p.week}: lowest margin ${p.min} °C, ${STATUS[p.status].label}</title></circle>`))
    .join("");
  const labels = points
    .map((p, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#6b7280">${p.week.slice(5)}</text>`)
    .join("");
  const ticks = [0, 3, 6]
    .filter((t) => t >= lo && t <= hi)
    .map((t) => `<text x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${t}°</text>`)
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Lowest dew margin by week">
  <rect x="${pad.l}" y="${y(3)}" width="${W - pad.l - pad.r}" height="${y(lo) - y(3)}" fill="#b91c1c" fill-opacity=".07"/>
  <line x1="${pad.l}" x2="${W - pad.r}" y1="${y(3)}" y2="${y(3)}" stroke="#b91c1c" stroke-dasharray="4 4" stroke-opacity=".6"/>
  <text x="${pad.l + 6}" y="${y(3) + 14}" font-size="11" fill="#b91c1c">condensation risk below 3 °C</text>
  ${ticks}<polyline points="${line}" fill="none" stroke="#374151" stroke-width="2"/>${dots}${labels}
</svg>`;
}

export interface PageInput {
  summary: WeeklySummary;
  reportText: string;
  reportSource: "claude" | "template";
  reportNote?: string;
  /** The patrols the summary was built from, by section. */
  patrols: Map<number, PatrolMessage>;
  /** Earlier weekly summaries, oldest first, for the trend chart. */
  history: WeeklySummary[];
}

export function renderPage(p: PageInput): string {
  const s = p.summary;
  const chip = (st: Status) => `<span class="chip" style="background:${STATUS[st].color}">${STATUS[st].label}</span>`;
  const kindLabel = { wet: "Water", condensation_risk: "Condensation risk", cold_spot: "Cold spot", drifting: "Getting damper" };

  const sections = s.sections
    .map((sec) => {
      const patrol = p.patrols.get(sec.section);
      const trend = [...p.history, s].map((w) => {
        const x = w.sections.find((y) => y.section === sec.section);
        return { week: w.week, min: x?.minMarginC ?? null, status: x?.status ?? ("watch" as Status) };
      });
      const findings = sec.findings.length
        ? `<ol class="findings">${sec.findings
            .map((f) => `<li><b>${kindLabel[f.kind]}</b> at ${f.x} × ${f.y} cm, ${f.cells} cell${f.cells === 1 ? "" : "s"}: ${esc(f.detail)}</li>`)
            .join("")}</ol>`
        : `<p class="muted">Nothing flagged.</p>`;
      return `<section class="card">
  <h2>Section ${sec.section} ${chip(sec.status)}</h2>
  <p class="muted">Rover ${sec.rover} · patrol ${sec.patrolNo ?? "–"} · ${sec.readings} readings · battery ${sec.battery ?? "–"} V · lowest dew margin ${sec.minMarginC ?? "–"} °C${sec.faults.length ? ` · faults: ${esc(sec.faults.join(", "))}` : ""}</p>
  ${patrol ? mapSvg(patrol, sec) : `<p>No patrol this week.</p>`}
  <div class="legend"><span><i style="background:${marginColor(0.5)}"></i>≤ 1 °C</span><span><i style="background:${marginColor(3)}"></i>3 °C</span><span><i style="background:${marginColor(4.5)}"></i>4.5 °C</span><span><i style="background:${marginColor(6)}"></i>≥ 6 °C dew margin</span><span><i style="border:2px solid #0e7490"></i>wet probe</span></div>
  ${findings}
  <h3>Lowest dew margin, week by week</h3>
  ${trendSvg(trend)}
</section>`;
    })
    .join("\n");

  const paragraphs = p.reportText
    .split(/\n{2,}/)
    .map((para) => `<p>${esc(para).replace(/\n/g, "<br>")}</p>`)
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Crawl space report ${s.week}</title>
<style>
  :root { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; background: #f6f5f2; }
  body { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 0 0 4px; display: flex; gap: 10px; align-items: center; }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; margin: 18px 0 4px; }
  .card { background: #fff; border: 1px solid #e5e3de; border-radius: 10px; padding: 16px; margin-top: 16px; }
  .chip { color: #fff; border-radius: 999px; padding: 1px 10px; font-size: 13px; font-weight: 600; }
  .muted { color: #6b7280; font-size: 13px; margin: 0 0 10px; }
  svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: #6b7280; margin: 8px 0; }
  .legend i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; margin-right: 5px; vertical-align: -2px; box-sizing: border-box; }
  .findings { padding-left: 20px; margin: 8px 0 0; } .findings li { margin: 3px 0; }
  .report p { margin: 0 0 10px; }
</style></head>
<body>
  <h1>Crawl space report · ${s.week}</h1>
  <p class="muted">Overall ${chip(s.overall)} · generated ${s.generated.slice(0, 16).replace("T", " ")} UTC</p>
  <section class="card report">
    ${paragraphs}
    <p class="muted">${p.reportSource === "claude" ? "Written by Claude from the summary below; the flags come from fixed rules, not from Claude." : `Template report${p.reportNote ? ` (${esc(p.reportNote)})` : ""}. Set ANTHROPIC_API_KEY for a Claude-written report.`}</p>
  </section>
  ${sections}
</body></html>
`;
}

export function renderIndex(weeks: WeeklySummary[]): string {
  const rows = [...weeks]
    .reverse()
    .map((w) => `<tr><td><a href="${w.week}/index.html">${w.week}</a></td><td><span class="chip" style="background:${STATUS[w.overall].color}">${STATUS[w.overall].label}</span></td><td>${w.sections.map((s) => `S${s.section}: ${s.minMarginC ?? "–"} °C`).join(", ")}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Crawl space reports</title>
<style>:root{font:15px/1.5 system-ui,sans-serif;color:#1f2328;background:#f6f5f2}body{max-width:760px;margin:0 auto;padding:24px 16px}
table{border-collapse:collapse;width:100%;background:#fff}td,th{border-bottom:1px solid #e5e3de;padding:8px;text-align:left}
.chip{color:#fff;border-radius:999px;padding:1px 10px;font-size:13px;font-weight:600}</style></head>
<body><h1>Crawl space reports</h1><table><tr><th>Week</th><th>Status</th><th>Lowest dew margin</th></tr>${rows}</table></body></html>`;
}
