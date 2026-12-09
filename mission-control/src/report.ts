// Weekly report: Claude turns the summary JSON (never raw readings) into a short plain-language report.
// Without ANTHROPIC_API_KEY, or if the call fails, a template report is written from the same summary,
// so the pipeline always produces something.

import type { Finding, SectionSummary, WeeklySummary } from "./types.ts";

export const MODEL = process.env.CLAUDE_MODEL ?? "claude-sonnet-5-5";

export function buildPrompt(s: WeeklySummary): string {
  return `You are writing a weekly crawl space report from sensor summaries.
The crawl space is heated, concrete, three sections. Positions are cm
from each section's home corner. Dew point margin (surface temperature
minus dew point) under 3 °C means condensation risk. "Drifting" areas were
compared against each spot's own average over the previous weeks.

Use only the data given. If a patrol failed or data is missing, say so.
Keep it short: for each section give the status (all_clear | watch |
act_now), what changed, and where to look, in plain language a homeowner
can act on. End with one line on rover health: batteries, faults, anything
needing a visit. No headings beyond the section names, no markdown tables.

Data: ${JSON.stringify(s)}`;
}

export interface ReportResult {
  text: string;
  source: "claude" | "template";
  note?: string;
}

export async function writeReport(s: WeeklySummary, opts: { apiKey?: string; fetchImpl?: typeof fetch } = {}): Promise<ReportResult> {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return { text: templateReport(s), source: "template", note: "ANTHROPIC_API_KEY not set" };
  try {
    const res = await (opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 800,
        messages: [{ role: "user", content: buildPrompt(s) }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
    if (!text) throw new Error("empty response");
    return { text, source: "claude" };
  } catch (e) {
    return { text: templateReport(s), source: "template", note: `Claude call failed: ${(e as Error).message}` };
  }
}

const STATUS_WORDS = { all_clear: "All clear", watch: "Watch", act_now: "Act now" } as const;

function where(f: Finding): string {
  return `about ${(f.x / 100).toFixed(1)} m along and ${(f.y / 100).toFixed(1)} m out from the home corner`;
}

function sectionLine(s: SectionSummary): string {
  const lines = [`Section ${s.section}: ${STATUS_WORDS[s.status]}.`];
  if (!s.patrolCompleted) lines.push(s.readings === 0 ? "No patrol data this week." : "The patrol didn't finish, so coverage is partial.");
  if (s.findings.length === 0 && s.readings > 0) {
    lines.push(`Nothing unusual. Lowest dew margin ${s.minMarginC} °C, surface around ${s.medianSurfaceC} °C.`);
  }
  for (const f of s.findings.slice(0, 3)) {
    const label = {
      wet: "Water on the floor",
      condensation_risk: "Condensation risk",
      cold_spot: "Cold spot",
      drifting: "Getting damper",
    }[f.kind];
    lines.push(`${label} ${where(f)} (${f.cells} cell${f.cells === 1 ? "" : "s"}): ${f.detail}.`);
  }
  return lines.join(" ");
}

export function templateReport(s: WeeklySummary): string {
  const out = [`Crawl space report, ${s.week}. Overall: ${STATUS_WORDS[s.overall]}.`, ""];
  for (const sec of s.sections) out.push(sectionLine(sec), "");
  const health = s.sections.map((x) => {
    const bits = [`rover ${x.rover} battery ${x.battery ?? "?"} V`];
    if (x.faults.length) bits.push(`faults: ${x.faults.join(", ")}`);
    return bits.join(", ");
  });
  out.push(`Rover health: ${health.join("; ")}.`);
  return out.join("\n");
}
