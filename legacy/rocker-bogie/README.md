> **Archived (Dec 2026).** This was the first design: a 6-wheel camera rover on a Pi 3 + Pico.
> The project moved to small ESP32 sensor rovers (see the main [README](../../README.md)).
> Kept for reference; nothing here is maintained.

# Crawl Rover

A ~$200, 30 cm, 3D-printable rocker-bogie rover that patrols a crawl space, photographs it,
and uses an LLM vision model to flag changes (water, cracks, pests, insulation damage)
week over week.

Inspired by [NASA-JPL's Open Source Rover](https://github.com/nasa-jpl/open-source-rover)
and Roger Cheng's [Sawppy](https://github.com/Roger-random/Sawppy_Rover). Shrunk, simplified
and pointed at one boring, useful job.

**Safety by design:** the rover never charges under the house. Its battery pack unplugs
and is charged by hand, indoors and attended. See [docs/wiring.md](docs/wiring.md).

## How it works

```
 phone / Home Assistant ──► Pi 3 (Docker) ──USB serial──► Pico ──► 6 motors, 4 steering servos
                               │  camera                    │      encoders, gyro, battery sense
                               │                            │
                               ▼                            ▼
                   teach & repeat route            real-time control + safety stops
                               │
                               ▼ (back at the hatch, good Wi-Fi)
                   photos ──► home server ──► LLM vision diff vs last week ──► alert
```

1. **Teach** — drive the route once from a phone; the rover records turns, distances and
   photo stops. The route starts and ends at the crawl-space hatch.
2. **Repeat** — each week, plug in a charged pack and start a run. The rover replays the
   route (`turn_to` + `move` segments holding gyro heading), stopping to photograph each
   spot. AprilTags at reachable spots reset drift.
3. **Analyse** — back at the hatch, photos upload and a server compares them with last
   week's. The Pi then shuts down; you switch off and take the pack to charge.

## Hardware (~$200)

| Part | Est. |
|---|---|
| 6× N20 6V gear motors w/ hall encoders | $50 |
| 4× MG90S metal-gear servos (corner steering) | $15 |
| 3× TB6612FNG motor drivers | $12 |
| Raspberry Pi Pico | $5 |
| MPU6050 IMU | $5 |
| Pi Camera Module 3 Wide | $35 |
| LED headlights + MOSFET | $10 |
| 2× 18650 (reputable seller) + balancing 2S BMS + XT30 + switch + fuse | $25 |
| 5V 3A + 6V 3A buck converters | $12 |
| PETG + TPU filament | $25 |
| 623 bearings, M3 hardware, wire, split loom | $15 |
| 2S balance charger (skip if you own one) | $25 |
| Raspberry Pi 3 Model B | (reused) |

Prices are rough estimates; shop around.

## Repo layout

```
docs/wiring.md          power path, charging, weekly routine, Pico pin map
firmware/pico/          MicroPython: main.py, config.py, kinematics.py
rover/                  Pi 3 software, runs in Docker (app/ in progress)
tests/                  laptop-runnable tests (python3 tests/test_kinematics.py)
hardware/               CAD (coming)
```

## Status

- [x] Steering + wheel-speed kinematics (Ackermann, 4-wheel steer, spin in place) — tested
- [x] Pico firmware: motors, servos, encoders, gyro, battery sense, JSON serial protocol
- [x] Wiring, removable-pack power path, manual charging procedure
- [x] Docker setup for the Pi 3
- [ ] Pi app: phone joystick, teach recording, replay, AprilTag drift correction, clean shutdown
- [ ] Photo upload + LLM comparison service
- [ ] CAD: rocker, bogie, differential, body, battery bay
- [ ] First crawl-space run

## Flashing the Pico

Install MicroPython on the Pico, then copy the three files with
[mpremote](https://docs.micropython.org/en/latest/reference/mpremote.html):

```
mpremote cp firmware/pico/config.py firmware/pico/kinematics.py firmware/pico/main.py :
mpremote reset
```

Keep the rover still for the first second after power-up (gyro calibration). Test with
`mpremote` or any serial terminal: `{"cmd":"status"}`.

## Safety

Lithium cells: use a balancing BMS, the fuse in `docs/wiring.md`, cells from a reputable
seller, and only charge attended, indoors, at room temperature. You are responsible for
your build.

## License

Software: MIT (see `LICENSE`). Hardware designs, when added: CERN-OHL-P-2.0.
