// The simulated crawl space: one section's walls, obstacles and damp spots, plus geometry helpers.
// Coordinates are mm, origin at the home corner (bottom-left), x to the right, y up.
// Layout sizes are examples, not measurements of the real crawl space.

export interface Seg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export interface DampSpot {
  x: number;
  y: number;
  /** Radius of the damp area, mm. */
  r: number;
  /** 0 = barely damp, 1 = standing water at the centre. */
  wetness: number;
}

export interface Layout {
  name: string;
  widthMm: number;
  heightMm: number;
  boxes: Box[];
}

export const LAYOUTS: Layout[] = [
  {
    name: "Section 1 (example, 6 × 4 m)",
    widthMm: 6000,
    heightMm: 4000,
    boxes: [
      { x: 2950, y: 1950, w: 100, h: 100, label: "post" },
      { x: 4200, y: 3300, w: 900, h: 700, label: "furnace" },
    ],
  },
  {
    name: "Section 2 (example, 5 × 3.5 m)",
    widthMm: 5000,
    heightMm: 3500,
    boxes: [
      { x: 1600, y: 1700, w: 100, h: 100, label: "post" },
      { x: 3400, y: 1700, w: 100, h: 100, label: "post" },
      { x: 0, y: 2900, w: 700, h: 600, label: "water heater" },
    ],
  },
  {
    name: "Section 3 (example, L-shaped)",
    widthMm: 6000,
    heightMm: 4500,
    boxes: [
      { x: 4000, y: 2700, w: 2000, h: 1800, label: "footing" },
      { x: 2000, y: 1500, w: 100, h: 100, label: "post" },
    ],
  },
];

export function segments(layout: Layout): Seg[] {
  const { widthMm: w, heightMm: h } = layout;
  const segs: Seg[] = [
    { x1: 0, y1: 0, x2: w, y2: 0 },
    { x1: w, y1: 0, x2: w, y2: h },
    { x1: w, y1: h, x2: 0, y2: h },
    { x1: 0, y1: h, x2: 0, y2: 0 },
  ];
  for (const b of layout.boxes) {
    segs.push(
      { x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y },
      { x1: b.x + b.w, y1: b.y, x2: b.x + b.w, y2: b.y + b.h },
      { x1: b.x + b.w, y1: b.y + b.h, x2: b.x, y2: b.y + b.h },
      { x1: b.x, y1: b.y + b.h, x2: b.x, y2: b.y },
    );
  }
  return segs;
}

/** Distance from (ox, oy) along angle (radians) to the nearest segment, capped at maxMm. */
export function raycast(segs: Seg[], ox: number, oy: number, angle: number, maxMm: number): number {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = maxMm;
  for (const s of segs) {
    const ex = s.x2 - s.x1;
    const ey = s.y2 - s.y1;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((s.x1 - ox) * ey - (s.y1 - oy) * ex) / den;
    const u = ((s.x1 - ox) * dy - (s.y1 - oy) * dx) / den;
    if (t >= 0 && u >= 0 && u <= 1 && t < best) best = t;
  }
  return best;
}

/** Closest point on a segment to (px, py). */
function closest(s: Seg, px: number, py: number): [number, number] {
  const ex = s.x2 - s.x1;
  const ey = s.y2 - s.y1;
  const len2 = ex * ex + ey * ey;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - s.x1) * ex + (py - s.y1) * ey) / len2));
  return [s.x1 + t * ex, s.y1 + t * ey];
}

/**
 * Pushes a circle of radius r out of every segment it overlaps.
 * Returns the corrected position and the push directions (unit normals pointing away from walls).
 */
export function resolveCollisions(segs: Seg[], x: number, y: number, r: number) {
  const normals: Array<[number, number]> = [];
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const s of segs) {
      const [cx, cy] = closest(s, x, y);
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d < r && d > 1e-6) {
        const nx = dx / d;
        const ny = dy / d;
        x = cx + nx * r;
        y = cy + ny * r;
        normals.push([nx, ny]);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return { x, y, normals };
}

/** Small seeded random generator so runs repeat exactly. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normally distributed noise (Box-Muller). */
export function gauss(rand: () => number, sd: number): number {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
