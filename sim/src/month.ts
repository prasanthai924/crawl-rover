// A fake month (or two) of weekly patrols, with a damp spot that slowly grows by the foundation wall.
// Each patrol is sent as one message on crawl/rover/{n}/patrol, exactly like the relay will.
//
//   npm run month                                  write 8 weeks straight into data/
//   npm run month -- --mqtt red-door:1883          publish to a broker instead
//   npm run month -- --weeks 6 --section 2 --start 2026-11-01

import type { PatrolSummary } from "../../core/src/types.ts";
import type { PatrolMessage } from "../../mission-control/src/types.ts";
import { Simulation } from "./sim.ts";
import { LAYOUTS, type DampSpot, type Layout } from "./world.ts";

export interface MonthOptions {
  weeks?: number;
  section?: number;
  /** ISO date of the first patrol (a Sunday works best). Patrols run at 2 am, weekly. */
  start?: string;
  seed?: number;
  /** The leak scenario: where the damp spot appears, which week, and how fast it grows. */
  leak?: { x: number; y: number; firstWeek: number };
}

/** The damp spot for a given week: nothing before firstWeek, then a slow seep that spreads and gets wetter. */
export function leakForWeek(week: number, leak: { x: number; y: number; firstWeek: number }): DampSpot | null {
  const n = week - leak.firstWeek; // 0 = the first week it exists
  if (n < 0) return null;
  return {
    x: leak.x,
    y: leak.y,
    r: Math.min(400 + n * 100, 1000),
    wetness: Math.min(0.15 + n * 0.15, 0.95),
  };
}

export function defaultLeak(layout: Layout) {
  // Halfway along the bottom foundation wall, 35 cm out from it: where seepage usually starts.
  return { x: Math.round(layout.widthMm * 0.55), y: 350, firstWeek: 3 };
}

export function* monthOfPatrols(o: MonthOptions = {}): Generator<{ week: number; damp: DampSpot | null; message: PatrolMessage }> {
  const weeks = o.weeks ?? 8;
  const section = o.section ?? 1;
  const layout = LAYOUTS[section - 1] ?? LAYOUTS[0]!;
  const leak = o.leak ?? defaultLeak(layout);
  const start = new Date(`${o.start ?? "2026-11-01"}T02:00:00Z`);

  for (let w = 1; w <= weeks; w++) {
    const damp = leakForWeek(w, leak);
    const sim = new Simulation({
      layout,
      damp: damp ? [damp] : [],
      seed: (o.seed ?? 1) * 100 + w,
      patrolNo: w,
      // Batteries slowly run down over the weeks.
      batteryV: 5.4 - w * 0.03,
      rover: { roverId: section },
    });
    sim.run();
    const done = sim.events.find((e) => e.kind === "patrol_complete");
    const summary: PatrolSummary =
      done && done.kind === "patrol_complete" ? done.summary : sim.patrol.summary(sim.lastFrame!);
    const started = new Date(start.getTime() + (w - 1) * 7 * 86400000).toISOString();
    yield {
      week: w,
      damp,
      message: { rover: section, patrol: w, started, section, summary, readings: sim.readings },
    };
  }
}

// ------------------------------------------------------------------ CLI

if (process.argv[1]?.endsWith("month.js")) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const mqtt = opt("mqtt");
  const o: MonthOptions = {
    weeks: Number(opt("weeks") ?? 8),
    section: Number(opt("section") ?? 1),
    start: opt("start"),
    seed: Number(opt("seed") ?? 1),
  };

  const { Store } = await import("../../mission-control/src/store.ts");
  const { MqttClient } = await import("../../mission-control/src/mqtt.ts");
  const client = mqtt
    ? await MqttClient.connect({ host: mqtt.split(":")[0], port: Number(mqtt.split(":")[1] ?? 1883) })
    : null;
  const store = client ? null : new Store();

  for (const { week, damp, message } of monthOfPatrols(o)) {
    const leakText = damp ? `damp spot r=${damp.r / 10} cm, wetness ${damp.wetness.toFixed(2)}` : "no leak yet";
    if (client) await client.publish(`crawl/rover/${message.rover}/patrol`, JSON.stringify(message));
    else store!.savePatrol(message);
    console.log(`week ${week}  ${message.started.slice(0, 10)}  ${message.readings.length} readings  ${leakText}`);
  }
  if (client) await client.end();
  console.log(client ? `Published to ${mqtt}` : `Saved to ${store!.dir}/patrols`);
}
