// Mission control on red-door.
//
//   npm run mission -- listen --mqtt localhost:1883     store every patrol the relay publishes
//   npm run mission -- report [--week 2026-W49] [--all] [--mqtt localhost:1883]
//
// `listen` runs all the time (e.g. as a systemd service or a Docker container).
// `report` runs weekly from cron, e.g. Sunday 6 am: 0 6 * * 0
// Environment: CRAWL_DATA (default ./data), ANTHROPIC_API_KEY, CLAUDE_MODEL.

import { MqttClient } from "./mqtt.ts";
import { Store } from "./store.ts";
import type { PatrolMessage } from "./types.ts";
import { haPayload, runWeekly } from "./weekly.ts";

export async function listen(client: MqttClient, store: Store, log: (s: string) => void = console.log) {
  await client.subscribe("crawl/rover/+/patrol", (topic, payload) => {
    try {
      const m = JSON.parse(payload.toString("utf8")) as PatrolMessage;
      if (!Array.isArray(m.readings) || typeof m.rover !== "number") throw new Error("not a patrol message");
      const file = store.savePatrol(m);
      log(`patrol ${m.patrol} from rover ${m.rover}: ${m.readings.length} readings -> ${file}`);
    } catch (e) {
      log(`ignored message on ${topic}: ${(e as Error).message}`);
    }
  });
  await client.subscribe("crawl/rover/+/alert", (topic, payload) => {
    const line = `${new Date().toISOString()} ${topic} ${payload.toString("utf8")}`;
    store.appendLog(line);
    log(line);
  });
}

function parseHost(s: string | undefined) {
  const [host, port] = (s ?? "localhost:1883").split(":");
  return { host: host || "localhost", port: Number(port ?? 1883) };
}

if (process.argv[1]?.endsWith("service.js")) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const store = new Store();
  const cmd = args[0];

  if (cmd === "listen") {
    const client = await MqttClient.connect({ ...parseHost(opt("mqtt")), clientId: "crawl-mission" });
    await listen(client, store);
    console.log(`Listening on crawl/rover/+/patrol, saving to ${store.dir}`);
  } else if (cmd === "report") {
    const results = await runWeekly(store, { week: opt("week"), all: args.includes("--all") });
    for (const r of results) {
      console.log(`${r.summary.week}: ${r.summary.overall} (${r.reportSource}) -> ${r.dir}/index.html`);
    }
    const mqtt = opt("mqtt");
    const last = results[results.length - 1];
    if (mqtt && last) {
      const client = await MqttClient.connect(parseHost(mqtt));
      await client.publish("crawl/report", JSON.stringify(haPayload(last)));
      await client.end();
      console.log(`Published crawl/report to ${mqtt}`);
    }
    if (last) console.log(`\n${last.reportText}`);
  } else {
    console.log("Usage: npm run mission -- listen --mqtt host:port | report [--week YYYY-Www] [--all] [--mqtt host:port]");
    process.exitCode = 1;
  }
}
