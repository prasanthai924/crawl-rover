// The patrol state machine. It turns sensor frames into motor commands, readings and events.
//
// It knows nothing about hardware or the simulator: feed it a Frame every control tick and it
// returns what to do. The simulator runs this file as-is; the ESP32 firmware follows the same
// states and rules (blueprint: "Patrol and navigation" and the fault table).
//
// Patrol: leave the home corner -> follow the walls once round (right-hand rule) -> straight
// passes across the middle -> return to the home corner and reset position -> upload -> sleep.

import { clamp, dewPointC, norm360, round, wrapDeg } from "./physics.ts";
import {
  DEFAULT_CONFIG,
  type Frame,
  type MotorCommand,
  type PatrolEvent,
  type PatrolState,
  type PatrolSummary,
  type Reading,
  type RoverConfig,
  type TickResult,
} from "./types.ts";

const STOP: MotorCommand = { left: 0, right: 0 };

/** Everything an action can look at while it runs. */
interface Ctx {
  f: Frame;
  /** Heading relative to the start of the patrol, degrees, wrapped to [0, 360). */
  h: number;
  cfg: RoverConfig;
  /** Distance driven since this action started, mm. */
  travelled: number;
}

/** One step of motion. Returns a motor command, or "done" when finished. */
interface Action {
  name: string;
  start?: number;
  step(c: Ctx): MotorCommand | "done";
}

function turnTo(heading: number): Action {
  return {
    name: `turn ${Math.round(heading)}°`,
    step(c) {
      const err = wrapDeg(heading - c.h);
      if (Math.abs(err) < 2.5) return "done";
      const s = clamp(Math.abs(err) / 30, 0.35, 1) * c.cfg.turnSpeed * Math.sign(err);
      return { left: -s, right: s };
    },
  };
}

function turnBy(deg: number): Action {
  let inner: Action | null = null;
  return {
    name: `turn by ${deg}°`,
    step(c) {
      inner ??= turnTo(norm360(c.h + deg));
      return inner.step(c);
    },
  };
}

interface DriveOpts {
  heading: number;
  distMm?: number;
  /** Stop when the front sensor reads under this. */
  untilFrontMm?: number;
  speed?: number;
}

function drive(o: DriveOpts): Action {
  return {
    name: `drive ${Math.round(o.heading)}°`,
    step(c) {
      if (o.distMm !== undefined && c.travelled >= o.distMm) return "done";
      if (o.untilFrontMm !== undefined && c.f.frontMm < o.untilFrontMm) return "done";
      const err = wrapDeg(o.heading - c.h);
      // Big heading error: turn on the spot first.
      if (Math.abs(err) > 20) return turnTo(o.heading).step(c) as MotorCommand;
      const corr = clamp(err * 0.03, -0.3, 0.3);
      const v = o.speed ?? c.cfg.cruise;
      return { left: v - corr, right: v + corr };
    },
  };
}

/** The short move between two passes. Named so the patrol can tell when it hits the far wall. */
function step(o: DriveOpts): Action {
  const a = drive(o);
  return { ...a, name: "step east" };
}

function reverse(distMm: number): Action {
  return {
    name: "reverse",
    step(c) {
      if (c.travelled >= distMm) return "done";
      return { left: -0.4, right: -0.4 };
    },
  };
}

/** Right-hand wall following. Never finishes on its own; the patrol decides when the lap is done. */
function wallFollow(): Action {
  let spinning = false;
  // Smoothed side distance and its rate of change, for a PD controller that doesn't wobble.
  let side: number | null = null;
  let rate = 0;
  let lost: { odo: number; h: number } | null = null;
  return {
    name: "wall follow",
    step(c) {
      const { f, cfg } = c;
      const prev = side;
      side = side === null ? f.sideMm : side * 0.6 + f.sideMm * 0.4;
      rate = prev === null ? 0 : rate * 0.7 + (side - prev) * 0.3;
      // Inner corner or obstacle ahead: spin left until the way is clear.
      if (f.frontMm < cfg.frontStopMm + 40) spinning = true;
      if (spinning) {
        if (f.frontMm > cfg.frontStopMm * 2.5 && f.sideMm < cfg.wallLostMm) {
          spinning = false;
          side = f.sideMm;
          rate = 0;
        } else return { left: -cfg.turnSpeed, right: cfg.turnSpeed };
      }
      // Outer corner: the wall fell away on the right. Drive on to clear the corner with the
      // body, arc right through 90°, then go straight until the side sensor finds the wall again.
      if (f.sideMm > cfg.wallLostMm) {
        if (lost === null) lost = { odo: c.travelled, h: c.h };
        const along = c.travelled - lost.odo;
        const turned = -wrapDeg(c.h - lost.h);
        if (along < 90) return { left: cfg.cruise, right: cfg.cruise };
        if (turned < 85 && turned > -30) return { left: cfg.cruise, right: cfg.cruise * 0.35 };
        return { left: cfg.cruise, right: cfg.cruise };
      }
      lost = null;
      const err = side - cfg.wallTargetMm; // positive = too far from the wall
      const corr = clamp(err * 0.0015 + rate * 0.06, -0.3, 0.3);
      return { left: cfg.cruise + corr, right: cfg.cruise - corr };
    },
  };
}

export class Patrol {
  readonly cfg: RoverConfig;
  readonly patrolNo: number;

  state: PatrolState = "WAKE";
  /** Estimated position in mm from the home corner (dead reckoning). */
  x: number;
  y: number;
  /** Estimated heading, degrees [0, 360). */
  h = 0;

  private headingOffset: number | null = null;
  private startMs = 0;
  private lastL = 0;
  private lastR = 0;
  private lastCmd: MotorCommand = STOP;
  private odometer = 0;
  private sinceSample = 0;

  private queue: Action[] = [];
  private current: Action | null = null;
  private actionStartOdo = 0;
  private interrupts: Action[] = [];

  private wallStartOdo = 0;
  private lastMoveMs = 0;
  private lastTicksL = 0;
  private lastTicksR = 0;
  private stuckAttempts = 0;
  private odoAtLastRetry = 0;
  private stuckRetriesTotal = 0;
  private wetStreak = 0;
  private waterAlerted = false;
  private returnTries = 0;
  private timedOut = false;
  private faults: string[] = [];
  private readings: Reading[] = [];
  private homeDriftCm: number | null = null;

  constructor(cfg: Partial<RoverConfig> = {}, patrolNo = 1) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.patrolNo = patrolNo;
    this.x = this.cfg.homeX;
    this.y = this.cfg.homeY;
  }

  get finished(): boolean {
    return this.state === "DONE" || this.state === "SKIPPED" || this.state === "SAFE_MODE";
  }

  get allReadings(): readonly Reading[] {
    return this.readings;
  }

  get currentAction(): string {
    return this.interrupts[0]?.name ?? this.current?.name ?? "-";
  }

  step(f: Frame): TickResult {
    const events: PatrolEvent[] = [];
    if (this.headingOffset === null) {
      this.headingOffset = f.headingDeg;
      this.startMs = f.tMs;
      this.lastL = this.lastTicksL = f.ticksL;
      this.lastR = this.lastTicksR = f.ticksR;
      this.lastMoveMs = f.tMs;
    }
    this.updateOdometry(f);

    let reading: Reading | undefined;
    let motor: MotorCommand = STOP;

    switch (this.state) {
      case "WAKE":
        if (f.batteryV < this.cfg.lowBatteryV) {
          events.push({ kind: "alert", tMs: f.tMs, alert: "low_battery" });
          this.faults.push("low_battery");
          this.setState("SKIPPED", f, events);
          break;
        }
        this.setState("LEAVE_HOME", f, events);
        this.queue = [drive({ heading: 0, distMm: 300, untilFrontMm: this.cfg.frontStopMm })];
        break;

      case "LEAVE_HOME":
      case "WALL_FOLLOW":
      case "CROSS":
      case "RETURN":
        motor = this.move(f, events);
        reading = this.maybeSample(f, events);
        break;

      case "UPLOAD": {
        const summary = this.summary(f);
        events.push({ kind: "patrol_complete", tMs: f.tMs, summary });
        this.setState("DONE", f, events);
        break;
      }

      case "DONE":
      case "SKIPPED":
      case "SAFE_MODE":
        break;
    }

    this.lastCmd = motor;
    return { motor, state: this.state, reading, events };
  }

  summary(f: Frame): PatrolSummary {
    return {
      rover: this.cfg.roverId,
      patrol: this.patrolNo,
      durationS: round((f.tMs - this.startMs) / 1000, 1),
      distanceM: round(this.odometer / 1000, 2),
      readings: this.readings.length,
      wetReadings: this.readings.filter((r) => r.wet).length,
      stuckRetries: this.stuckRetriesTotal,
      faults: [...this.faults],
      homeDriftCm: this.homeDriftCm,
      batteryV: round(f.batteryV, 2),
    };
  }

  // ---------------------------------------------------------------- internals

  private setState(s: PatrolState, f: Frame, events: PatrolEvent[]) {
    this.state = s;
    events.push({ kind: "state", state: s, tMs: f.tMs });
  }

  private updateOdometry(f: Frame) {
    const mmPerTick = (Math.PI * this.cfg.wheelDiameterMm) / this.cfg.ticksPerRev;
    // Single-channel encoders can't tell direction; use the direction we last commanded.
    const dL = (f.ticksL - this.lastL) * mmPerTick * Math.sign(this.lastCmd.left);
    const dR = (f.ticksR - this.lastR) * mmPerTick * Math.sign(this.lastCmd.right);
    this.lastL = f.ticksL;
    this.lastR = f.ticksR;
    this.h = norm360(f.headingDeg - (this.headingOffset ?? 0));
    const d = (dL + dR) / 2;
    const rad = (this.h * Math.PI) / 180;
    this.x += d * Math.cos(rad);
    this.y += d * Math.sin(rad);
    const dist = (Math.abs(dL) + Math.abs(dR)) / 2;
    this.odometer += dist;
    this.sinceSample += Math.abs(d);
  }

  private ctx(f: Frame): Ctx {
    return { f, h: this.h, cfg: this.cfg, travelled: this.odometer - this.actionStartOdo };
  }

  /** Run interrupts first (bumper, stuck recovery), then the current plan. */
  private move(f: Frame, events: PatrolEvent[]): MotorCommand {
    const cfg = this.cfg;

    // Patrol-wide checks.
    if (!this.timedOut && f.tMs - this.startMs > cfg.patrolTimeoutMs && this.state !== "RETURN") {
      this.timedOut = true;
      this.faults.push("timeout");
      events.push({ kind: "alert", tMs: f.tMs, alert: "timeout" });
      this.beginReturn(f, events);
    }
    if (f.batteryV < cfg.criticalBatteryV && this.state !== "RETURN") {
      this.faults.push("battery_critical");
      events.push({ kind: "alert", tMs: f.tMs, alert: "low_battery" });
      this.beginReturn(f, events);
    }

    if (this.checkStuck(f, events)) return STOP;

    // Bumper: back off and turn left, then carry on with whatever we were doing.
    if (f.bumper && this.lastCmd.left + this.lastCmd.right > 0 && this.interrupts.length === 0) {
      events.push({ kind: "bumper", tMs: f.tMs, x: round(this.x / 10), y: round(this.y / 10) });
      this.pushInterrupt([reverse(60), turnBy(30)]);
    }

    if (this.interrupts.length > 0) {
      const a = this.interrupts[0]!;
      const out = a.step({ ...this.ctx(f), travelled: this.odometer - (a.start ?? this.odometer) });
      if (out !== "done") return out;
      this.interrupts.shift();
      if (this.interrupts[0]) this.interrupts[0].start = this.odometer;
      this.actionStartOdo = this.odometer;
      return STOP;
    }

    // Phase-specific logic that can end the phase.
    if (this.state === "WALL_FOLLOW") {
      const lapDist = this.odometer - this.wallStartOdo;
      const toHome = Math.hypot(this.x - cfg.homeX, this.y - cfg.homeY);
      if (lapDist > cfg.minLapMm && toHome < cfg.lapCloseMm) {
        this.beginCross(f, events);
      }
    }

    if (!this.current) {
      this.current = this.queue.shift() ?? null;
      this.actionStartOdo = this.odometer;
      if (!this.current) {
        this.nextPhase(f, events);
        return STOP;
      }
    }

    const out = this.current.step(this.ctx(f));
    if (out === "done") {
      this.onActionDone(this.current, f, events);
      this.current = null;
      return STOP;
    }
    return out;
  }

  private pushInterrupt(actions: Action[]) {
    this.interrupts.push(...actions);
    if (this.interrupts[0]) this.interrupts[0].start = this.odometer;
  }

  private onActionDone(a: Action, f: Frame, events: PatrolEvent[]) {
    // A straight drive that ended on the front sensor hit something: log it.
    if (a.name.startsWith("drive") && f.frontMm < this.cfg.frontStopMm + 60) {
      events.push({ kind: "obstacle", tMs: f.tMs, x: round(this.x / 10), y: round(this.y / 10) });
    }
    if (this.state === "RETURN") this.onReturnStep(a, f, events);
    // A step between passes that was cut short means the far wall: crossing is done.
    if (this.state === "CROSS" && a.name === "step east" && this.ctx(f).travelled < this.cfg.crossSpacingMm * 0.8) {
      this.queue = [];
    }
  }

  private nextPhase(f: Frame, events: PatrolEvent[]) {
    switch (this.state) {
      case "LEAVE_HOME":
        this.setState("WALL_FOLLOW", f, events);
        this.wallStartOdo = this.odometer;
        this.queue = [wallFollow()];
        break;
      case "CROSS":
        this.beginReturn(f, events);
        break;
      case "RETURN":
        this.setState("UPLOAD", f, events);
        break;
      default:
        break;
    }
  }

  private beginCross(f: Frame, events: PatrolEvent[]) {
    this.setState("CROSS", f, events);
    const cfg = this.cfg;
    const plan: Action[] = [
      // Back to the bottom wall, face east.
      drive({ heading: 270, distMm: 3000, untilFrontMm: cfg.frontStopMm + 60 }),
      turnTo(0),
    ];
    for (let i = 0; i < cfg.crossPasses; i++) {
      const up = i % 2 === 0 ? 90 : 270;
      plan.push(
        step({ heading: 0, distMm: cfg.crossSpacingMm, untilFrontMm: cfg.frontStopMm + 60 }),
        turnTo(up),
        drive({ heading: up, distMm: 20000, untilFrontMm: cfg.frontStopMm + 60 }),
        turnTo(0),
      );
    }
    this.queue = plan;
    this.current = null;
  }

  /**
   * Going home: west until the west wall, then south along it until the bottom wall.
   * In the corner, the side sensor sees the west wall and the front sensor the bottom wall,
   * which gives a measured position to reset dead reckoning against.
   */
  private beginReturn(f: Frame, events: PatrolEvent[]) {
    if (this.state !== "RETURN") this.setState("RETURN", f, events);
    this.interrupts = [];
    this.queue = this.homeLegs();
    this.current = null;
  }

  /** West to the west wall, then south along it to the home corner. */
  private homeLegs(): Action[] {
    const stop = this.cfg.frontStopMm;
    return [
      turnTo(180),
      drive({ heading: 180, distMm: 30000, untilFrontMm: stop }),
      turnTo(270),
      drive({ heading: 270, distMm: 30000, untilFrontMm: stop }),
    ];
  }

  private onReturnStep(a: Action, f: Frame, events: PatrolEvent[]) {
    const cfg = this.cfg;
    if (a.name === "drive 180°" && this.x > 700) {
      // Blocked on the way west by something other than the wall: sidestep south and retry.
      this.retryReturn(f, events, [
        turnTo(270),
        drive({ heading: 270, distMm: 300, untilFrontMm: cfg.frontStopMm }),
        ...this.homeLegs(),
      ]);
      return;
    }
    if (a.name === "drive 270°" && this.queue.length === 0) {
      const sideToWall = f.sideMm + cfg.sideSensorOffsetMm;
      const frontToWall = f.frontMm + cfg.frontSensorOffsetMm;
      if (this.y > 700 || f.sideMm > cfg.wallLostMm) {
        // Not in the corner yet (blocked, or drifted off the wall): try again from here.
        this.retryReturn(f, events, this.homeLegs());
        return;
      }
      // Home corner: reset position from the two walls, and heading to due south.
      const drift = Math.hypot(this.x - sideToWall, this.y - frontToWall);
      this.homeDriftCm = round(drift / 10);
      events.push({ kind: "home_reset", tMs: f.tMs, driftMm: Math.round(drift) });
      this.x = sideToWall;
      this.y = frontToWall;
      this.headingOffset = f.headingDeg - 270;
      this.h = 270;
      this.queue.push(turnTo(0));
    }
  }

  private retryReturn(f: Frame, events: PatrolEvent[], plan: Action[]) {
    this.returnTries++;
    if (this.returnTries > 6) {
      this.faults.push("lost_home");
      events.push({ kind: "alert", tMs: f.tMs, alert: "lost_home" });
      this.queue = [];
      return;
    }
    this.queue = plan;
  }

  /** Stuck = a wheel is being driven but its encoder hasn't moved for stuckMs. */
  private checkStuck(f: Frame, events: PatrolEvent[]): boolean {
    const cfg = this.cfg;
    const drivingL = Math.abs(this.lastCmd.left) > 0.15;
    const drivingR = Math.abs(this.lastCmd.right) > 0.15;
    const movedL = f.ticksL !== this.lastTicksL;
    const movedR = f.ticksR !== this.lastTicksR;
    this.lastTicksL = f.ticksL;
    this.lastTicksR = f.ticksR;
    if ((drivingL && !movedL) || (drivingR && !movedR)) {
      if (f.tMs - this.lastMoveMs < cfg.stuckMs) return false;
    } else {
      this.lastMoveMs = f.tMs;
      if (this.odometer - this.odoAtLastRetry > 1500) this.stuckAttempts = 0;
      return false;
    }

    this.lastMoveMs = f.tMs;
    this.stuckAttempts++;
    this.stuckRetriesTotal++;
    this.odoAtLastRetry = this.odometer;
    if (this.stuckAttempts > cfg.maxStuckRetries) {
      this.faults.push("stuck");
      events.push({ kind: "alert", tMs: f.tMs, alert: "stuck" });
      this.setState("SAFE_MODE", f, events);
      return true;
    }
    events.push({ kind: "stuck_retry", tMs: f.tMs, attempt: this.stuckAttempts });
    this.interrupts = [];
    this.pushInterrupt([reverse(80), turnBy(30)]);
    return true;
  }

  private maybeSample(f: Frame, events: PatrolEvent[]): Reading | undefined {
    if (this.sinceSample < this.cfg.sampleEveryMm) return undefined;
    this.sinceSample = 0;
    const wet = f.probeRaw < this.cfg.wetThreshold;
    const flags: string[] = [];
    if (this.state === "WALL_FOLLOW" && f.sideMm < 250) flags.push("wall");
    if (f.frontMm < this.cfg.frontStopMm + 60) flags.push("obstacle");
    if (wet) flags.push("wet");
    const r: Reading = {
      rover: this.cfg.roverId,
      patrol: this.patrolNo,
      t: round((f.tMs - this.startMs) / 1000, 1),
      x: round(this.x / 10, 0),
      y: round(this.y / 10, 0),
      heading: Math.round(this.h) % 360,
      air_c: round(f.airC, 1),
      rh: round(f.rh, 1),
      dew_c: round(dewPointC(f.airC, f.rh), 1),
      surface_c: round(f.surfaceC, 1),
      wet,
      probe_raw: Math.round(f.probeRaw),
      lux: Math.round(f.lux),
      flags,
    };
    this.readings.push(r);

    this.wetStreak = wet ? this.wetStreak + 1 : 0;
    if (!wet) this.waterAlerted = false;
    if (this.wetStreak >= this.cfg.wetConfirm && !this.waterAlerted) {
      this.waterAlerted = true;
      events.push({ kind: "alert", tMs: f.tMs, alert: "water_detected" });
    }
    return r;
  }
}
