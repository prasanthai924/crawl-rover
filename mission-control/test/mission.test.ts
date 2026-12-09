import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBroker } from "../src/devbroker.ts";
import { MqttClient, topicMatches } from "../src/mqtt.ts";
import { weeklySummary } from "../src/analysis.ts";
import { buildPrompt, writeReport } from "../src/report.ts";
import { Store, isoWeek } from "../src/store.ts";
import { runWeekly } from "../src/weekly.ts";
import { listen } from "../src/service.ts";
import { monthOfPatrols } from "../../sim/src/month.ts";
import type { PatrolMessage, WeeklySummary } from "../src/types.ts";

// One simulated 8-week month with a leak, and one without, shared by the tests below.
const leakMonth = [...monthOfPatrols({ weeks: 8 })].map((x) => x.message);
const dryMonth = [...monthOfPatrols({ weeks: 8, leak: { x: 0, y: 0, firstWeek: 99 } })].map((x) => x.message);

function weekByWeek(msgs: PatrolMessage[]): WeeklySummary[] {
  return msgs.map((m) => {
    const w = isoWeek(new Date(m.started));
    return weeklySummary(w, msgs.filter((p) => isoWeek(new Date(p.started)) <= w));
  });
}

test("topic wildcards", () => {
  assert.ok(topicMatches("crawl/rover/+/patrol", "crawl/rover/2/patrol"));
  assert.ok(!topicMatches("crawl/rover/+/patrol", "crawl/rover/2/alert"));
  assert.ok(topicMatches("crawl/#", "crawl/rover/2/alert"));
  assert.ok(!topicMatches("crawl/rover/+", "crawl/rover/2/patrol"));
});

test("a patrol message travels over MQTT into the store", async () => {
  const port = 18900 + Math.floor(Math.random() * 50);
  const broker = await startBroker(port);
  const store = new Store(mkdtempSync(join(tmpdir(), "crawl-")));
  const mission = await MqttClient.connect({ port });
  let got = 0;
  await listen(mission, store, () => got++);
  const relay = await MqttClient.connect({ port });
  const msg = leakMonth[0]!;
  await relay.publish("crawl/rover/1/patrol", JSON.stringify(msg)); // ~40 KB
  for (let i = 0; i < 40 && got === 0; i++) await new Promise((r) => setTimeout(r, 25));
  await relay.end();
  await mission.end();
  broker.close();
  const stored = store.patrols();
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0], msg);
});

test("a dry month stays all clear", () => {
  for (const w of weekByWeek(dryMonth)) assert.equal(w.overall, "all_clear", w.week);
});

test("a growing seep is watched before it is wet, then flagged act now, in the right place", () => {
  const weeks = weekByWeek(leakMonth);
  const statuses = weeks.map((w) => w.overall);
  const firstWatch = statuses.indexOf("watch");
  const firstAct = statuses.indexOf("act_now");
  // The leak starts in week 3 (index 2).
  assert.ok(firstWatch >= 2 && firstWatch < firstAct, statuses.join(" "));
  assert.equal(statuses[7], "act_now");
  const wet = weeks[7]!.sections[0]!.findings.find((f) => f.kind === "wet")!;
  // Leak centre: 55 % along a 6 m wall, 35 cm out = (330, 35) cm.
  assert.ok(Math.hypot(wet.x - 330, wet.y - 35) < 60, `wet area at ${wet.x}, ${wet.y}`);
  assert.ok(weeks[firstWatch]!.sections[0]!.findings.some((f) => f.kind === "drifting"));
});

test("Claude gets the summary, never the raw readings", () => {
  const s = weeklySummary(isoWeek(new Date(leakMonth[7]!.started)), leakMonth);
  const prompt = buildPrompt(s);
  assert.ok(prompt.includes('"overall":"act_now"'));
  assert.ok(!prompt.includes("probe_raw"));
  assert.ok(prompt.length < 8000);
});

test("report: Claude text when the call works, template when it doesn't", async () => {
  const s = weeklySummary(isoWeek(new Date(leakMonth[7]!.started)), leakMonth);
  const ok = (async () =>
    new Response(JSON.stringify({ content: [{ type: "text", text: "Section 1: Act now." }] }), { status: 200 })) as typeof fetch;
  const bad = (async () => new Response("overloaded", { status: 529 })) as typeof fetch;
  const a = await writeReport(s, { apiKey: "test", fetchImpl: ok });
  assert.equal(a.source, "claude");
  assert.equal(a.text, "Section 1: Act now.");
  const b = await writeReport(s, { apiKey: "test", fetchImpl: bad });
  assert.equal(b.source, "template");
  assert.match(b.note!, /529/);
  assert.match(b.text, /Water on the floor/);
  const c = await writeReport(s, { apiKey: "" });
  assert.equal(c.source, "template");
});

test("the weekly job writes a page, a summary and the report for every week", async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), "crawl-")));
  for (const m of leakMonth) store.savePatrol(m);
  const results = await runWeekly(store, { all: true, apiKey: "" });
  assert.equal(results.length, 8);
  const last = results[7]!;
  for (const f of ["index.html", "summary.json", "report.txt"]) assert.ok(existsSync(join(last.dir, f)));
  const html = readFileSync(join(last.dir, "index.html"), "utf8");
  assert.match(html, /Act now/);
  assert.match(html, /<svg/);
  assert.ok(existsSync(join(store.dir, "reports", "index.html")));
});
