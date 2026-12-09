# Crawl Rover

Small, camera-free sensor rovers that patrol a crawl space once a week on AA batteries,
map moisture and condensation risk, and send their readings home for a plain-language
weekly report.

One rover per crawl space section. Each one follows the walls of its section, crosses the
middle a few times, takes a reading every 25 cm, returns to a home corner and sleeps. The
design borrows from Voyager: long autonomy, a strict power budget, store-and-forward data
and a safe mode.

## How it works

```
 rover (ESP32-C3, 4x AA) ──ESP-NOW──► relay (ESP32, mains) ──WiFi/MQTT──► red-door
   sensors, wall following,              mailbox for commands              database, moisture maps,
   store-and-forward log                                                   anomaly scoring, Claude
                                                                           weekly report, Home Assistant
```

The math on red-door decides what is unusual; Claude only explains it, so the report can't
invent a problem the data doesn't show.

## Repo layout

```
core/             Patrol and safe-mode logic in TypeScript. No hardware, no DOM.
                  The simulator runs it today; the firmware follows the same state machine.
sim/              Browser simulator: a 2D crawl space section, a simulated rover with noisy
                  encoders, drifting gyro and distance sensors, and damp spots you click to place.
firmware/rover/   ESP32-C3 rover firmware (stage 1+)
firmware/relay/   ESP32 relay firmware (stage 1+)
mission-control/  red-door service: MQTT, patrol storage, analysis, weekly Claude report pages
docs/             Wiring, parts, build notes
legacy/           The first design (6-wheel camera rover on a Pi 3 + Pico), archived
```

## Simulator

Needs Node 22+.

```
npm install       # TypeScript + Node types (dev only)
npm run build     # compile core + sim (TypeScript)
npm run sim       # serve the simulator at http://localhost:8080/sim/
npm test          # core logic, patrols, mission control
npm run headless  # one full patrol in the terminal, prints a summary
npm run demo      # 8 simulated weeks over MQTT -> weekly reports in data/demo/reports/
```

In the simulator you can place damp spots, jam a wheel, drain the battery or turn the
crawl space lights on, then watch how the rover and its readings respond. Readings use the
same JSON shape the rover will send over MQTT, so they can feed mission control before the
hardware exists.

What the simulator can't tell you: wheel slip on dusty concrete, distance sensors on dark
surfaces, radio dead spots and real battery drain. Only the real rover shows those.

## Hardware (rover 1)

| Part | Pick |
|---|---|
| Brain | ESP32-C3 SuperMini (4 MB), a second one for the relay |
| Drive | 2x GA12-N20 6V 100 RPM Hall-encoder motors, 43 mm wheels, mini ball caster |
| Motor driver | DRV8833 |
| Power | 4x AA NiMH (low self-discharge) in a switched holder |
| Air | SHT40 temperature + humidity |
| Surface | MLX90614 IR thermometer, pointing down |
| Distance | 2x VL53L0X (front + right side) |
| Motion | MPU-6050 |
| Light | BH1750 |
| Bumper | Roller-lever microswitch |
| Water | Two stainless contacts dragged on the floor |
| Chassis | 3 mm acrylic plate, M3 hardware |

## Build stages

- [ ] 0. Fixed Zigbee leak and humidity sensors
- [ ] 1. Sensors on the desk talking to red-door
- [ ] 2. Driving: wall following and straight passes
- [ ] 3. Patrol and safe mode
- [ ] 4. Mission control: database, maps, dashboard, Home Assistant (first version runs on simulated data)
- [ ] 5. Weekly Claude report (first version runs on simulated data)
- [ ] 6. Rovers 2 and 3
- [ ] 7. Measured battery life
- On hold: camera add-on (ESP32-CAM), radar (mmWave on the relay)

## License

Software: MIT (see `LICENSE`).
