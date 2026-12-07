// Browser front end for the simulator: draws the section and the rover, and wires up the controls.

import type { PatrolEvent, Reading } from "../../core/src/types.ts";
import { Simulation } from "./sim.ts";
import { LAYOUTS, type DampSpot } from "./world.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("view");
const ctx = canvas.getContext("2d")!;
const layoutSel = $<HTMLSelectElement>("layout");
const runBtn = $<HTMLButtonElement>("run");

LAYOUTS.forEach((l, i) => layoutSel.add(new Option(l.name, String(i))));

let damp: DampSpot[] = [];
let sim = makeSim();
let running = false;
let logged = 0;

function makeSim(): Simulation {
  const layout = LAYOUTS[Number(layoutSel.value) || 0]!;
  const s = new Simulation({
    layout,
    damp,
    seed: Number($<HTMLInputElement>("seed").value) || 1,
    batteryV: Number($<HTMLInputElement>("battery").value) || 5.4,
    lightsOn: $<HTMLInputElement>("lights").checked,
  });
  // Damp spots are shared by reference so clicks during a run take effect immediately.
  damp = s.damp;
  return s;
}

function reset() {
  sim = makeSim();
  logged = 0;
  $("log").textContent = "";
  setRunning(false);
  render();
}

function setRunning(on: boolean) {
  running = on && !sim.finished;
  runBtn.textContent = running ? "Pause" : sim.finished ? "Finished" : "Start";
  runBtn.disabled = sim.finished;
}

// ------------------------------------------------------------------ drawing

function view() {
  const l = sim.layout;
  const pad = 30;
  const scale = Math.min((canvas.width - 2 * pad) / l.widthMm, (canvas.height - 2 * pad) / l.heightMm);
  const ox = (canvas.width - l.widthMm * scale) / 2;
  const oy = (canvas.height + l.heightMm * scale) / 2;
  return {
    scale,
    px: (x: number) => ox + x * scale,
    py: (y: number) => oy - y * scale,
    mm: (cx: number, cy: number): [number, number] => [(cx - ox) / scale, (oy - cy) / scale],
  };
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function dewColor(r: Reading): string {
  const margin = r.surface_c - r.dew_c;
  return margin < 3 ? "#c2410c" : margin < 5 ? "#d4a017" : "#15803d";
}

function render() {
  const v = view();
  const l = sim.layout;
  const ink = css("--ink");
  const line = css("--line");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Floor
  ctx.fillStyle = css("--bg");
  ctx.fillRect(v.px(0), v.py(l.heightMm), l.widthMm * v.scale, l.heightMm * v.scale);

  // 1 m grid
  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 1000; x < l.widthMm; x += 1000) { ctx.moveTo(v.px(x), v.py(0)); ctx.lineTo(v.px(x), v.py(l.heightMm)); }
  for (let y = 1000; y < l.heightMm; y += 1000) { ctx.moveTo(v.px(0), v.py(y)); ctx.lineTo(v.px(l.widthMm), v.py(y)); }
  ctx.stroke();

  // Damp spots
  for (const d of damp) {
    const g = ctx.createRadialGradient(v.px(d.x), v.py(d.y), 0, v.px(d.x), v.py(d.y), d.r * v.scale);
    g.addColorStop(0, `rgba(14,116,144,${0.45 * d.wetness})`);
    g.addColorStop(1, "rgba(14,116,144,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(v.px(d.x), v.py(d.y), d.r * v.scale, 0, Math.PI * 2);
    ctx.fill();
  }

  // Walls and obstacles
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(v.px(0), v.py(l.heightMm), l.widthMm * v.scale, l.heightMm * v.scale);
  ctx.font = "12px system-ui, sans-serif";
  for (const b of l.boxes) {
    ctx.fillStyle = css("--muted");
    ctx.fillRect(v.px(b.x), v.py(b.y + b.h), b.w * v.scale, b.h * v.scale);
    if (b.w * v.scale > 50) {
      ctx.fillStyle = css("--panel");
      ctx.fillText(b.label, v.px(b.x) + 6, v.py(b.y + b.h) + 16);
    } else {
      ctx.fillStyle = css("--muted");
      ctx.fillText(b.label, v.px(b.x + b.w) + 4, v.py(b.y) + 2);
    }
  }
  ctx.fillStyle = css("--muted");
  ctx.fillText("home corner", v.px(0) + 4, v.py(0) - 6);

  // Paths
  const path = (pts: { x: number; y: number }[], color: string, dash: number[]) => {
    if (pts.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(dash);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(v.px(p.x), v.py(p.y)) : ctx.moveTo(v.px(p.x), v.py(p.y))));
    ctx.stroke();
    ctx.setLineDash([]);
  };
  path(sim.truePath, "#2f6fdf", []);
  path(sim.estPath, "#e8890c", [5, 4]);

  // Readings, placed where the rover thinks it was
  for (const r of sim.readings) {
    ctx.fillStyle = dewColor(r);
    ctx.beginPath();
    ctx.arc(v.px(r.x * 10), v.py(r.y * 10), 3.2, 0, Math.PI * 2);
    ctx.fill();
    if (r.wet) {
      ctx.strokeStyle = "#0e7490";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(v.px(r.x * 10), v.py(r.y * 10), 7, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Rover body, heading and distance-sensor rays
  const f = sim.lastFrame;
  const rx = v.px(sim.x);
  const ry = v.py(sim.y);
  const c = Math.cos(sim.theta);
  const s = Math.sin(sim.theta);
  if (f) {
    ctx.strokeStyle = "rgba(194,65,12,.6)";
    ctx.lineWidth = 1;
    const fo = sim.cfg.frontSensorOffsetMm;
    const so = sim.cfg.sideSensorOffsetMm;
    ctx.beginPath();
    ctx.moveTo(v.px(sim.x + c * fo), v.py(sim.y + s * fo));
    ctx.lineTo(v.px(sim.x + c * (fo + f.frontMm)), v.py(sim.y + s * (fo + f.frontMm)));
    ctx.moveTo(v.px(sim.x + s * so), v.py(sim.y - c * so));
    ctx.lineTo(v.px(sim.x + s * (so + f.sideMm)), v.py(sim.y - c * (so + f.sideMm)));
    ctx.stroke();
  }
  ctx.fillStyle = sim.patrol.state === "SAFE_MODE" ? "#c2410c" : ink;
  ctx.beginPath();
  ctx.arc(rx, ry, 70 * v.scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = css("--panel");
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(rx, ry);
  ctx.lineTo(rx + c * 70 * v.scale, ry - s * 70 * v.scale);
  ctx.stroke();

  updatePanel();
}

// ------------------------------------------------------------------ panel

function fmtTime(ms: number) {
  const t = Math.floor(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function describe(e: PatrolEvent): string | null {
  switch (e.kind) {
    case "state": return `state → ${e.state}`;
    case "bumper": return `bumper hit at (${e.x}, ${e.y}) cm`;
    case "stuck_retry": return `stuck, retry ${e.attempt}`;
    case "alert": return `ALERT ${e.alert}`;
    case "home_reset": return `home corner reset, drift ${(e.driftMm / 10).toFixed(1)} cm`;
    case "patrol_complete": return `patrol complete: ${e.summary.readings} readings, ${e.summary.distanceM} m`;
    case "obstacle": return null;
  }
}

function updatePanel() {
  $("s-state").textContent = sim.patrol.state;
  $("s-action").textContent = sim.finished ? "-" : sim.patrol.currentAction;
  $("s-time").textContent = fmtTime(sim.tMs);
  $("s-battery").textContent = sim.lastFrame ? `${sim.lastFrame.batteryV.toFixed(2)} V` : "-";
  $("s-readings").textContent = String(sim.readings.length);
  const err = Math.hypot(sim.x - sim.patrol.x, sim.y - sim.patrol.y) / 10;
  $("s-error").textContent = `${err.toFixed(1)} cm`;
  const alerts = sim.events.flatMap((e) => (e.kind === "alert" ? [e.alert] : []));
  const a = $("s-alerts");
  a.textContent = alerts.length ? [...new Set(alerts)].join(", ") : "none";
  a.className = alerts.length ? "alert" : "";
  const last = sim.readings[sim.readings.length - 1];
  $("reading").textContent = last ? JSON.stringify(last, null, 1) : "-";

  const log = $("log");
  for (; logged < sim.events.length; logged++) {
    const e = sim.events[logged]!;
    const text = describe(e);
    if (text) log.textContent += `${fmtTime(e.tMs).padStart(5)}  ${text}\n`;
  }
  log.scrollTop = log.scrollHeight;
}

// ------------------------------------------------------------------ loop

let lastWall = performance.now();
let debt = 0;
function frame(now: number) {
  const dt = Math.min(now - lastWall, 100);
  lastWall = now;
  if (running) {
    debt += dt * Number($<HTMLSelectElement>("speed").value);
    while (debt >= sim.dtMs && !sim.finished) {
      sim.step();
      debt -= sim.dtMs;
    }
    if (sim.finished) setRunning(false);
    render();
  }
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ controls

runBtn.onclick = () => setRunning(!running);
$("reset").onclick = reset;
layoutSel.onchange = () => { damp = []; reset(); };
$("lights").onchange = () => { sim.lightsOn = $<HTMLInputElement>("lights").checked; };
$("jam").onclick = () => { sim.jamLeft = true; };
$("clearDamp").onclick = () => { damp.length = 0; render(); };
$("download").onclick = () => {
  const blob = new Blob([JSON.stringify(sim.readings, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `patrol-${sim.layout.name.split(" ")[1]}-seed${$<HTMLInputElement>("seed").value}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};

canvas.addEventListener("click", (ev) => {
  const rect = canvas.getBoundingClientRect();
  const cx = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const cy = ((ev.clientY - rect.top) / rect.height) * canvas.height;
  const [x, y] = view().mm(cx, cy);
  if (x < 0 || y < 0 || x > sim.layout.widthMm || y > sim.layout.heightMm) return;
  if (ev.shiftKey) {
    const i = damp.findIndex((d) => Math.hypot(d.x - x, d.y - y) < d.r);
    if (i >= 0) damp.splice(i, 1);
  } else {
    damp.push({ x, y, r: 500, wetness: 0.9 });
  }
  render();
});

render();
requestAnimationFrame(frame);
