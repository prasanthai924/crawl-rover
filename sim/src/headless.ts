// Runs one full patrol in the terminal and prints what happened.
//   npm run headless
//   npm run headless -- --section 2 --damp 3000,1500 --battery 4.5 --jam --seed 7 --json

import { LAYOUTS, type DampSpot } from "./world.ts";
import { Simulation } from "./sim.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const section = Number(opt("section") ?? 1);
const layout = LAYOUTS[section - 1] ?? LAYOUTS[0]!;
const damp: DampSpot[] = [];
const dampArg = opt("damp");
if (dampArg) {
  for (const p of dampArg.split(";")) {
    const [x, y] = p.split(",").map(Number);
    if (x !== undefined && y !== undefined) damp.push({ x, y, r: 450, wetness: 0.9 });
  }
}

const sim = new Simulation({
  layout,
  damp,
  seed: Number(opt("seed") ?? 1),
  batteryV: Number(opt("battery") ?? 5.4),
  lightsOn: args.includes("--lights"),
});
if (args.includes("--jam")) {
  // Jam the left wheel two minutes in.
  while (sim.tMs < 120_000 && !sim.finished) sim.step();
  sim.jamLeft = true;
}
sim.run();

if (args.includes("--json")) {
  process.stdout.write(JSON.stringify(sim.readings, null, 2) + "\n");
} else {
  const done = sim.events.find((e) => e.kind === "patrol_complete");
  console.log(`Layout:   ${layout.name}`);
  console.log(`Final:    ${sim.patrol.state} after ${(sim.tMs / 60000).toFixed(1)} min simulated`);
  console.log(`Readings: ${sim.readings.length}`);
  if (done && done.kind === "patrol_complete") console.log("Summary: ", JSON.stringify(done.summary));
  console.log("Events:");
  for (const e of sim.events) {
    if (e.kind === "obstacle") continue;
    const t = (e.tMs / 1000).toFixed(1).padStart(6);
    const { kind, tMs: _t, ...rest } = e;
    console.log(`  ${t}s  ${kind} ${JSON.stringify(rest)}`);
  }
  const first = sim.readings[0];
  if (first) console.log("First reading:", JSON.stringify(first));
}
