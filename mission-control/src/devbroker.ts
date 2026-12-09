// A tiny MQTT broker for tests and for trying the pipeline on a laptop without Mosquitto.
// QoS 0 only, no retained messages, no auth. Use Mosquitto on red-door for the real thing.
//   node dist/mission-control/src/devbroker.js [port]

import { createServer, type Server, type Socket } from "node:net";
import { PKT, PacketReader, packet, parsePublish, topicMatches } from "./mqtt.ts";

export function startBroker(port = 1883): Promise<Server> {
  const subs = new Map<Socket, string[]>();

  const server = createServer((sock) => {
    subs.set(sock, []);
    const reader = new PacketReader((p) => {
      switch (p.type) {
        case PKT.CONNECT:
          sock.write(packet(PKT.CONNACK, 0, Buffer.from([0, 0])));
          break;
        case PKT.SUBSCRIBE: {
          const id = p.body.subarray(0, 2);
          let off = 2;
          const granted: number[] = [];
          while (off < p.body.length) {
            const len = p.body.readUInt16BE(off);
            subs.get(sock)!.push(p.body.subarray(off + 2, off + 2 + len).toString("utf8"));
            off += 2 + len + 1;
            granted.push(0);
          }
          sock.write(packet(PKT.SUBACK, 0, Buffer.concat([id, Buffer.from(granted)])));
          break;
        }
        case PKT.PUBLISH: {
          const { topic, payload } = parsePublish(p.body, p.flags);
          const tlen = Buffer.alloc(2);
          tlen.writeUInt16BE(Buffer.byteLength(topic));
          const out = packet(PKT.PUBLISH, 0, Buffer.concat([tlen, Buffer.from(topic), payload]));
          for (const [s, filters] of subs) {
            if (filters.some((f) => topicMatches(f, topic))) s.write(out);
          }
          break;
        }
        case PKT.PINGREQ:
          sock.write(packet(PKT.PINGRESP, 0, Buffer.alloc(0)));
          break;
        case PKT.DISCONNECT:
          sock.end();
          break;
      }
    });
    sock.on("data", (d: Buffer) => reader.push(d));
    sock.on("close", () => subs.delete(sock));
    sock.on("error", () => subs.delete(sock));
  });

  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1]?.endsWith("devbroker.js")) {
  const port = Number(process.argv[2] ?? 1883);
  startBroker(port).then(() => console.log(`Dev MQTT broker on port ${port} (QoS 0, for testing only)`));
}
