// Small pure helpers used by the patrol logic and mission control.

/** Dew point in °C from air temperature (°C) and relative humidity (%), Magnus formula. */
export function dewPointC(airC: number, rh: number): number {
  const b = 17.62;
  const c = 243.12;
  const gamma = Math.log(Math.max(rh, 0.1) / 100) + (b * airC) / (c + airC);
  return (c * gamma) / (b - gamma);
}

/** Wrap an angle in degrees to the range (-180, 180]. */
export function wrapDeg(a: number): number {
  let x = ((a + 180) % 360 + 360) % 360 - 180;
  if (x === -180) x = 180;
  return x;
}

/** Wrap an angle in degrees to [0, 360). */
export function norm360(a: number): number {
  return ((a % 360) + 360) % 360;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function round(v: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
