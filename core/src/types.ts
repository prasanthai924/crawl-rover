// Shared types between the patrol logic, the simulator and (later) the firmware.
// Units: mm and ms inside the rover, degrees for heading (0 = +x, counter-clockwise positive).
// Readings sent home use cm for position, matching the blueprint's MQTT format.

/** One snapshot of everything the rover can sense, taken every control tick. */
export interface Frame {
  tMs: number;
  /** Front VL53L0X, mm. Values above the sensor range come back as maxRangeMm. */
  frontMm: number;
  /** Right-side VL53L0X, mm. */
  sideMm: number;
  bumper: boolean;
  /** Cumulative encoder ticks. Single-channel encoders: they only count up. */
  ticksL: number;
  ticksR: number;
  /** Gyro-integrated heading, degrees, unwrapped (can exceed 360). */
  headingDeg: number;
  batteryV: number;
  airC: number;
  rh: number;
  surfaceC: number;
  /** Water probe ADC, 0-4095. Wet reads low. */
  probeRaw: number;
  lux: number;
}

/** Motor command for one tick, each side -1 (full reverse) to 1 (full forward). */
export interface MotorCommand {
  left: number;
  right: number;
}

/** One patrol reading, the shape sent to red-door on crawl/rover/{n}/patrol. */
export interface Reading {
  rover: number;
  patrol: number;
  /** Seconds since the patrol started. */
  t: number;
  /** cm from the home corner. */
  x: number;
  y: number;
  heading: number;
  air_c: number;
  rh: number;
  dew_c: number;
  surface_c: number;
  wet: boolean;
  probe_raw: number;
  lux: number;
  flags: string[];
}

export type PatrolState =
  | "WAKE"
  | "LEAVE_HOME"
  | "WALL_FOLLOW"
  | "CROSS"
  | "RETURN"
  | "UPLOAD"
  | "DONE"
  | "SKIPPED"
  | "SAFE_MODE";

export type PatrolEvent =
  | { kind: "state"; state: PatrolState; tMs: number }
  | { kind: "obstacle"; tMs: number; x: number; y: number }
  | { kind: "bumper"; tMs: number; x: number; y: number }
  | { kind: "stuck_retry"; tMs: number; attempt: number }
  | { kind: "alert"; tMs: number; alert: "stuck" | "low_battery" | "water_detected" | "lost_home" | "timeout" }
  | { kind: "home_reset"; tMs: number; driftMm: number }
  | { kind: "patrol_complete"; tMs: number; summary: PatrolSummary };

export interface PatrolSummary {
  rover: number;
  patrol: number;
  durationS: number;
  distanceM: number;
  readings: number;
  wetReadings: number;
  stuckRetries: number;
  faults: string[];
  /** Odometry error found when the rover reset itself in the home corner. */
  homeDriftCm: number | null;
  batteryV: number;
}

export interface TickResult {
  motor: MotorCommand;
  state: PatrolState;
  reading?: Reading;
  events: PatrolEvent[];
}

export interface RoverConfig {
  roverId: number;
  wheelDiameterMm: number;
  trackWidthMm: number;
  /** Encoder ticks per wheel revolution (after the gearbox). */
  ticksPerRev: number;
  /** Distance between readings. */
  sampleEveryMm: number;
  /** Target gap between the right side and the wall while wall following. */
  wallTargetMm: number;
  /** Side readings above this mean the wall is lost (an outer corner). */
  wallLostMm: number;
  /** Front distance that counts as an obstacle. */
  frontStopMm: number;
  /** Most straight passes across the middle. Crossing also ends at the far wall. */
  crossPasses: number;
  crossSpacingMm: number;
  /** A lap counts as finished after at least this much driving... */
  minLapMm: number;
  /** ...and coming back within this distance of the home corner. */
  lapCloseMm: number;
  stuckMs: number;
  maxStuckRetries: number;
  patrolTimeoutMs: number;
  /** Below this at wake: skip the patrol, check in only. */
  lowBatteryV: number;
  /** Below this mid-patrol: give up and go home. */
  criticalBatteryV: number;
  /** Water probe raw value under this counts as wet. */
  wetThreshold: number;
  /** Wet readings in a row before raising water_detected. */
  wetConfirm: number;
  cruise: number;
  turnSpeed: number;
  /** Where the rover's centre sits at the start of a patrol, mm from each wall. */
  homeX: number;
  homeY: number;
  /** Distance from the rover's centre to the front and side distance sensors. */
  frontSensorOffsetMm: number;
  sideSensorOffsetMm: number;
}

export const DEFAULT_CONFIG: RoverConfig = {
  roverId: 1,
  wheelDiameterMm: 43,
  trackWidthMm: 110,
  ticksPerRev: 700,
  sampleEveryMm: 250,
  wallTargetMm: 100,
  wallLostMm: 400,
  frontStopMm: 120,
  crossPasses: 10,
  crossSpacingMm: 900,
  minLapMm: 3000,
  lapCloseMm: 450,
  stuckMs: 3000,
  maxStuckRetries: 3,
  patrolTimeoutMs: 20 * 60 * 1000,
  lowBatteryV: 4.6,
  criticalBatteryV: 4.4,
  wetThreshold: 2000,
  wetConfirm: 2,
  cruise: 0.6,
  turnSpeed: 0.45,
  homeX: 110,
  homeY: 110,
  frontSensorOffsetMm: 70,
  sideSensorOffsetMm: 55,
};
