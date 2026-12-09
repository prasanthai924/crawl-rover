# Mission control (red-door)

Stores every patrol the relay publishes, works out what's unusual with fixed rules, and gets a
short weekly report written by Claude. Each week becomes one HTML page with a dew-margin map per
section and a week-by-week trend.

## Try the whole pipeline on a laptop

```
npm install
npm run demo        # then open data/demo/reports/index.html
```

The demo starts a small built-in MQTT broker and mission control, then the simulator publishes
8 weekly patrols over MQTT. A damp spot appears by the foundation wall in week 3 and slowly
grows, and a report is built for every week. With the example settings, the report goes to
**Watch** 1–2 weeks after the seep starts (the spot is getting damper than its own history,
before the probe feels any water), and to **Act now** once the probe reads wet.

## On red-door

```
npm run mission -- listen --mqtt localhost:1883     # keep running: stores patrols as they arrive
npm run mission -- report --mqtt localhost:1883     # weekly, from cron: 0 6 * * 0
```

Settings come from the environment:

| Variable | Default | What it does |
|---|---|---|
| `CRAWL_DATA` | `./data` | Where patrols and reports are stored |
| `ANTHROPIC_API_KEY` | none | Without it, a template report is written from the same summary |
| `CLAUDE_MODEL` | `claude-sonnet-5-5` | Model for the weekly report |

Until the rover exists, feed it simulated weeks: `npm run month -- --mqtt localhost:1883`.

## MQTT topics

| Topic | Direction | Content |
|---|---|---|
| `crawl/rover/{n}/patrol` | relay → mission | One message per patrol: `{rover, patrol, started, section, summary, readings[]}` |
| `crawl/rover/{n}/alert` | relay → mission | Stuck, low battery, water detected, lost home (logged to `events.log`) |
| `crawl/report` | mission → Home Assistant | Overall and per-section status, lowest dew margin, battery, report text |

## How a week is judged

Each section's latest patrol is binned into 25 cm cells. Neighbouring flagged cells are grouped
into areas, and single-cell blips are ignored for everything except water.

| Flag | Rule |
|---|---|
| Water | Probe read wet. 2+ wet readings in a patrol = **Act now** |
| Condensation risk | Surface less than 3 °C above the dew point. Under 1 °C = **Act now** |
| Cold spot | Surface 1.5 °C below the section's median |
| Getting damper | A spot's dew margin is 1 °C+ below its own average over the last 4 weeks |

Any flag, a failed patrol or a rover fault means **Watch**. The thresholds live in `RULES` in
`src/analysis.ts`. They were tuned on simulated data only, so revisit them after a few real
patrols.

Claude only sees the weekly summary (the flags, where they are and how big), never the raw
readings, so the report can't invent a problem the data doesn't show.

## Notes

- `src/mqtt.ts` is a small dependency-free MQTT client (QoS 0). It's enough for this link. Swap in
  the `mqtt` npm package if you ever need QoS 1/2 or TLS.
- `src/devbroker.ts` is for tests and the demo only. Use Mosquitto on red-door.
- Storage is one JSON file per patrol. Move to SQLite when the history gets long.
