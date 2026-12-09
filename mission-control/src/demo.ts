// The whole pipeline on one laptop, no hardware and no Mosquitto needed:
// dev broker -> mission control listening -> 8 simulated weekly patrols published over MQTT
// (a damp spot appears in week 3 and grows) -> a weekly report for every week.
//
//   npm run demo            then open data/reports/index.html

import { rmSync } from "node:fs";
import { monthOfPatrols } from "../../sim/src/month.ts";
import { startBroker } from "./devbroker.ts";
import { MqttClient } from "./mqtt.ts";
import { listen } from "./service.ts";
import { Store } from "./store.ts";
import { runWeekly } from "./weekly.ts";

const port = 18830;
const dataDir = process.env.CRAWL_DATA ?? "data/demo";
rmSync(dataDir, { recursive: true, force: true });
const store = new Store(dataDir);

const broker = await startBroker(port);
const mission = await MqttClient.connect({ port, clientId: "crawl-mission" });
let received = 0;
await listen(mission, store, () => received++);

const relay = await MqttClient.connect({ port, clientId: "crawl-relay-sim" });
for (const { week, damp, message } of monthOfPatrols({ weeks: 8 })) {
  await relay.publish(`crawl/rover/${message.rover}/patrol`, JSON.stringify(message));
  console.log(
    `week ${week}  patrol published (${message.readings.length} readings)  ${damp ? `leak: r ${damp.r / 10} cm, wetness ${damp.wetness.toFixed(2)}` : "no leak yet"}`,
  );
}
// Wait for the broker to deliver everything to mission control.
for (let i = 0; i < 100 && received < 8; i++) await new Promise((r) => setTimeout(r, 50));
await relay.end();
await mission.end();
broker.close();
console.log(`\nMission control stored ${received} patrols over MQTT.\n`);

const results = await runWeekly(store, { all: true });
for (const r of results) {
  const s = r.summary.sections[0]!;
  const kinds = [...new Set(s.findings.map((f) => f.kind))].join(", ") || "-";
  console.log(`${r.summary.week}  ${r.summary.overall.padEnd(9)}  lowest margin ${String(s.minMarginC).padStart(4)} °C  findings: ${kinds}`);
}
const last = results[results.length - 1]!;
console.log(`\nReports: ${store.dir}/reports/index.html (${last.reportSource} text)\n`);
console.log(last.reportText);
