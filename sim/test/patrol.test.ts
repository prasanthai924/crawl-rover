// End-to-end patrol tests: the real core/ logic driving the simulated rover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Simulation } from "../src/sim.ts";
import { LAYOUTS } from "../src/world.ts";

const alerts = (sim: Simulation) => sim.events.flatMap((e) => (e.kind === "alert" ? [e.alert] : []));

for (const layout of LAYOUTS) {
  test(`full patrol completes: ${layout.name}`, () => {
    const sim = new Simulation({ layout, seed: 1 });
    sim.run();
    assert.equal(sim.patrol.state, "DONE");
    assert.deepEqual(alerts(sim), []);
    assert.ok(sim.readings.length > 100, `only ${sim.readings.length} readings`);
    const reset = sim.events.find((e) => e.kind === "home_reset");
    assert.ok(reset && reset.kind === "home_reset", "never reset in the home corner");
    assert.ok(reset.driftMm < 300, `home drift ${reset.driftMm} mm`);
    assert.ok(sim.tMs < 20 * 60 * 1000, "patrol took over 20 minutes");
  });
}

test("readings have the MQTT shape", () => {
  const sim = new Simulation({ layout: LAYOUTS[0]!, seed: 2 });
  sim.run();
  const r = sim.readings[10]!;
  assert.deepEqual(Object.keys(r).sort(), [
    "air_c", "dew_c", "flags", "heading", "lux", "patrol", "probe_raw", "rh", "rover", "surface_c", "t", "wet", "x", "y",
  ]);
  assert.ok(r.dew_c < r.air_c);
});

test("a damp spot shows up as wet readings, a water alert and a colder surface", () => {
  const spot = { x: 2900, y: 1000, r: 700, wetness: 1 };
  const sim = new Simulation({ layout: LAYOUTS[0]!, seed: 1, damp: [spot] });
  sim.run();
  assert.ok(alerts(sim).includes("water_detected"));
  const wet = sim.readings.filter((r) => r.wet);
  assert.ok(wet.length >= 2);
  const near = sim.readings.filter((r) => Math.hypot(r.x * 10 - spot.x, r.y * 10 - spot.y) < 300);
  const far = sim.readings.filter((r) => Math.hypot(r.x * 10 - spot.x, r.y * 10 - spot.y) > 1500);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(avg(near.map((r) => r.surface_c)) < avg(far.map((r) => r.surface_c)) - 1);
});

test("a jammed wheel ends in safe mode after the retries", () => {
  const sim = new Simulation({ layout: LAYOUTS[0]!, seed: 1 });
  while (sim.tMs < 60_000) sim.step();
  sim.jamLeft = true;
  sim.run();
  assert.equal(sim.patrol.state, "SAFE_MODE");
  assert.ok(alerts(sim).includes("stuck"));
  assert.equal(sim.events.filter((e) => e.kind === "stuck_retry").length, 3);
});

test("low batteries at wake skip the patrol", () => {
  const sim = new Simulation({ layout: LAYOUTS[0]!, batteryV: 4.5 });
  sim.run();
  assert.equal(sim.patrol.state, "SKIPPED");
  assert.deepEqual(alerts(sim), ["low_battery"]);
  assert.equal(sim.readings.length, 0);
});

test("a patrol that runs too long gives up and goes home", () => {
  const sim = new Simulation({ layout: LAYOUTS[0]!, seed: 1, rover: { patrolTimeoutMs: 90_000 } });
  sim.run();
  assert.ok(alerts(sim).includes("timeout"));
  assert.equal(sim.patrol.state, "DONE");
  assert.ok(sim.events.some((e) => e.kind === "home_reset"));
});

test("lights left on show up in the light readings", () => {
  const sim = new Simulation({ layout: LAYOUTS[0]!, seed: 1, lightsOn: true });
  sim.run();
  assert.ok(sim.readings.every((r) => r.lux > 50));
});

test("same seed, same patrol", () => {
  const a = new Simulation({ layout: LAYOUTS[1]!, seed: 9 });
  const b = new Simulation({ layout: LAYOUTS[1]!, seed: 9 });
  a.run();
  b.run();
  assert.deepEqual(a.readings, b.readings);
});
