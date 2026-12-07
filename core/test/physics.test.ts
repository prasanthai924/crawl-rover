import { test } from "node:test";
import assert from "node:assert/strict";
import { dewPointC, wrapDeg, norm360 } from "../src/physics.ts";

test("dew point matches known values", () => {
  // 20 °C at 50 % RH has a dew point of about 9.3 °C.
  assert.ok(Math.abs(dewPointC(20, 50) - 9.3) < 0.1);
  // Saturated air: dew point equals air temperature.
  assert.ok(Math.abs(dewPointC(15, 100) - 15) < 0.01);
});

test("angle wrapping", () => {
  assert.equal(wrapDeg(190), -170);
  assert.equal(wrapDeg(-190), 170);
  assert.equal(wrapDeg(180), 180);
  assert.equal(norm360(-90), 270);
  assert.equal(norm360(725), 5);
});
