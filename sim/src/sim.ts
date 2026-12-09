// The simulation: a rover body in a section, sensors with noise, and the real patrol logic from core/.
// Physics is deliberately simple (2D, no inertia). It is good for testing logic, not for tuning motors.

import { Patrol } from "../../core/src/patrol.ts";
import { DEFAULT_CONFIG, type Frame, type MotorCommand, type PatrolEvent, type Reading, type RoverConfig } from "../../core/src/types.ts";
import { type DampSpot, type Layout, type Seg, gauss, raycast, resolveCollisions, rng, segments } from "./world.ts";

export interface SimOptions {
  layout: Layout;
  damp?: DampSpot[];
  seed?: number;
  /** Battery voltage at the start of the patrol (full pack is about 5.4 V at rest). */
  batteryV?: number;
  lightsOn?: boolean;
  rover?: Partial<RoverConfig>;
  /** Control tick, ms. The firmware will run at a similar rate. */
  dtMs?: number;
  /** Patrol number reported in readings (increments week to week). */
  patrolNo?: number;
}

/** Rover body constants (mm, mm/s). */
const BODY = {
  radius: 70,
  /** 100 RPM wheel, 43 mm diameter: about 225 mm/s at full power. */
  maxSpeed: 225,
  /** Water probe skid sits behind the centre. */
  probeBehind: 80,
  /** Gyro drift, degrees per second (about 0.3° a minute). */
  gyroBias: 0.005,
  maxRangeMm: 2000,
};

export interface Pose {
  x: number;
  y: number;
  /** degrees */
  h: number;
}

export class Simulation {
  readonly layout: Layout;
  readonly segs: Seg[];
  readonly damp: DampSpot[];
  readonly patrol: Patrol;
  readonly cfg: RoverConfig;
  readonly dtMs: number;

  tMs = 0;
  /** True pose of the rover body. */
  x: number;
  y: number;
  theta = 0;
  batteryV: number;
  lightsOn: boolean;
  /** Fault injection: a jammed left wheel stops turning and its encoder stops counting. */
  jamLeft = false;

  readings: Reading[] = [];
  events: PatrolEvent[] = [];
  truePath: Pose[] = [];
  estPath: Pose[] = [];
  lastFrame: Frame | null = null;
  lastCmd: MotorCommand = { left: 0, right: 0 };

  private rand: () => number;
  private ticksL = 0;
  private ticksR = 0;
  private gyroDeg = 0;
  private bumper = false;
  private gyroBias: number;

  constructor(o: SimOptions) {
    this.layout = o.layout;
    this.segs = segments(o.layout);
    this.damp = o.damp ?? [];
    this.rand = rng(o.seed ?? 1);
    this.cfg = { ...DEFAULT_CONFIG, ...o.rover };
    this.patrol = new Patrol(this.cfg, o.patrolNo ?? 1);
    this.dtMs = o.dtMs ?? 50;
    this.batteryV = o.batteryV ?? 5.4;
    this.lightsOn = o.lightsOn ?? false;
    this.x = this.cfg.homeX;
    this.y = this.cfg.homeY;
    this.gyroBias = BODY.gyroBias * (this.rand() < 0.5 ? -1 : 1);
  }

  get finished(): boolean {
    return this.patrol.finished;
  }

  /** Advance one control tick. */
  step(): void {
    const frame = this.sense();
    this.lastFrame = frame;
    const out = this.patrol.step(frame);
    this.lastCmd = out.motor;
    if (out.reading) this.readings.push(out.reading);
    this.events.push(...out.events);
    this.actuate(out.motor);
    this.tMs += this.dtMs;
    if (this.tMs % 500 === 0) {
      this.truePath.push({ x: this.x, y: this.y, h: (this.theta * 180) / Math.PI });
      this.estPath.push({ x: this.patrol.x, y: this.patrol.y, h: this.patrol.h });
    }
  }

  /** Run until the patrol finishes or maxMs of simulated time passes. */
  run(maxMs = 40 * 60 * 1000): void {
    while (!this.finished && this.tMs < maxMs) this.step();
  }

  // ----------------------------------------------------------------- sensors

  private sense(): Frame {
    const c = Math.cos(this.theta);
    const s = Math.sin(this.theta);
    const fx = this.x + c * this.cfg.frontSensorOffsetMm;
    const fy = this.y + s * this.cfg.frontSensorOffsetMm;
    const sx = this.x + s * this.cfg.sideSensorOffsetMm; // right side = heading - 90°
    const sy = this.y - c * this.cfg.sideSensorOffsetMm;
    const tof = (d: number) => (d >= BODY.maxRangeMm ? BODY.maxRangeMm : Math.max(20, d * (1 + gauss(this.rand, 0.02))));
    const frontMm = tof(raycast(this.segs, fx, fy, this.theta, BODY.maxRangeMm));
    const sideMm = tof(raycast(this.segs, sx, sy, this.theta - Math.PI / 2, BODY.maxRangeMm));

    const env = this.environment(this.x, this.y);
    const px = this.x - c * BODY.probeBehind;
    const py = this.y - s * BODY.probeBehind;
    const probeWet = this.probeWetness(px, py);
    const load = Math.abs(this.lastCmd.left) + Math.abs(this.lastCmd.right);

    return {
      tMs: this.tMs,
      frontMm,
      sideMm,
      bumper: this.bumper,
      ticksL: Math.floor(this.ticksL),
      ticksR: Math.floor(this.ticksR),
      headingDeg: this.gyroDeg,
      // Voltage sags a little under motor load.
      batteryV: this.batteryV - load * 0.05 + gauss(this.rand, 0.005),
      airC: env.airC + gauss(this.rand, 0.05),
      rh: env.rh + gauss(this.rand, 0.3),
      surfaceC: env.surfaceC + gauss(this.rand, 0.1),
      probeRaw: Math.max(0, Math.min(4095, 3900 - probeWet * 3200 + gauss(this.rand, 40))),
      lux: this.lightsOn ? 120 + gauss(this.rand, 5) : Math.abs(gauss(this.rand, 0.3)),
    };
  }

  /** Ground truth at a point: air, humidity and concrete surface temperature. */
  environment(x: number, y: number) {
    let airC = 18;
    let rh = 55;
    // Concrete near the foundation walls runs a little colder.
    const wallDist = Math.min(x, y, this.layout.widthMm - x, this.layout.heightMm - y);
    let surfaceC = 16 - Math.max(0, 1 - wallDist / 600) * 0.8;
    for (const d of this.damp) {
      const k = Math.max(0, 1 - Math.hypot(x - d.x, y - d.y) / d.r);
      // Damp concrete is cooled by evaporation and raises the humidity around it.
      surfaceC -= 4 * d.wetness * k;
      rh += 8 * d.wetness * k;
      airC -= 0.3 * d.wetness * k;
    }
    return { airC, rh: Math.min(rh, 99), surfaceC };
  }

  /** How wet the floor is under the probe, 0 to 1. Only the inner part of a damp spot is wet to touch. */
  private probeWetness(x: number, y: number): number {
    let w = 0;
    for (const d of this.damp) {
      const k = Math.max(0, 1 - Math.hypot(x - d.x, y - d.y) / (d.r * 0.6));
      if (d.wetness >= 0.4) w = Math.max(w, Math.min(1, k * 1.5) * d.wetness);
    }
    return w;
  }

  // --------------------------------------------------------------- actuation

  private actuate(cmd: MotorCommand): void {
    const dt = this.dtMs / 1000;
    const slip = () => 1 + gauss(this.rand, 0.02);
    let vL = Math.max(-1, Math.min(1, cmd.left)) * BODY.maxSpeed * slip();
    let vR = Math.max(-1, Math.min(1, cmd.right)) * BODY.maxSpeed * slip();
    // Motors below about 15% power don't overcome friction.
    if (Math.abs(cmd.left) < 0.12) vL = 0;
    if (Math.abs(cmd.right) < 0.12) vR = 0;
    if (this.jamLeft) vL = 0;

    const v = (vL + vR) / 2;
    const w = (vR - vL) / this.cfg.trackWidthMm;
    const nx = this.x + v * Math.cos(this.theta) * dt;
    const ny = this.y + v * Math.sin(this.theta) * dt;
    const res = resolveCollisions(this.segs, nx, ny, BODY.radius);

    // Bumper: contact on the front half. Pushing into a wall stalls the wheels (no ticks).
    const hx = Math.cos(this.theta);
    const hy = Math.sin(this.theta);
    this.bumper = res.normals.some(([ax, ay]) => ax * hx + ay * hy < -0.5);
    const stalled = res.normals.some(([ax, ay]) => (ax * hx + ay * hy) * Math.sign(v) < -0.5);

    this.x = res.x;
    this.y = res.y;
    this.theta += w * dt;
    const mmPerTick = (Math.PI * this.cfg.wheelDiameterMm) / this.cfg.ticksPerRev;
    if (!stalled) {
      this.ticksL += (Math.abs(vL) * dt) / mmPerTick;
      this.ticksR += (Math.abs(vR) * dt) / mmPerTick;
    }
    this.gyroDeg += ((w * dt * 180) / Math.PI) + this.gyroBias * dt + gauss(this.rand, 0.01);
    // About 45 mAh per 10-minute patrol out of ~1,600 usable: a few hundredths of a volt.
    this.batteryV -= (Math.abs(cmd.left) + Math.abs(cmd.right)) * 2.8e-5 * dt;
  }
}
