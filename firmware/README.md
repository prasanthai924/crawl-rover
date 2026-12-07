# Firmware

- `rover/` (coming) — ESP32-C3 SuperMini on the rover: sensors, motors, patrol state machine, ESP-NOW,
  deep sleep. Follows the same states and rules as `core/src/patrol.ts`.
- `relay/` (coming) — ESP32 at the crawl space entrance: ESP-NOW in, WiFi + MQTT out to red-door,
  holds a command mailbox per rover.

Starts at build stage 1 (sensors on the desk talking to red-door), once the parts arrive.
