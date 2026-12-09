// A minimal MQTT 3.1.1 client: connect, subscribe, publish, QoS 0 only, no dependencies.
// Enough for the relay -> red-door link and the simulator. Swap for the `mqtt` npm package
// if you ever need QoS 1/2, TLS or retained-message handling.

import { connect as tcpConnect, type Socket } from "node:net";

export const PKT = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  SUBSCRIBE: 8,
  SUBACK: 9,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const;

export interface Packet {
  type: number;
  flags: number;
  body: Buffer;
}

export function encodeLength(n: number): Buffer {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

export function str(s: string): Buffer {
  const b = Buffer.from(s, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}

export function packet(type: number, flags: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([(type << 4) | flags]), encodeLength(body.length), body]);
}

/** Splits a byte stream into MQTT packets. Feed it data; it calls back once per complete packet. */
export class PacketReader {
  private buf = Buffer.alloc(0);
  constructor(private onPacket: (p: Packet) => void) {}

  push(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 2) return;
      let mult = 1;
      let len = 0;
      let i = 1;
      let complete = false;
      for (; i < 5 && i < this.buf.length; i++) {
        const b = this.buf[i]!;
        len += (b & 0x7f) * mult;
        mult *= 128;
        if ((b & 0x80) === 0) {
          complete = true;
          break;
        }
      }
      if (!complete) return;
      const start = i + 1;
      if (this.buf.length < start + len) return;
      const first = this.buf[0]!;
      const body = this.buf.subarray(start, start + len);
      this.buf = this.buf.subarray(start + len);
      this.onPacket({ type: first >> 4, flags: first & 0x0f, body: Buffer.from(body) });
    }
  }
}

/** Reads a topic + payload out of a QoS 0 PUBLISH body. */
export function parsePublish(body: Buffer, flags: number): { topic: string; payload: Buffer } {
  const tlen = body.readUInt16BE(0);
  const topic = body.subarray(2, 2 + tlen).toString("utf8");
  let off = 2 + tlen;
  if (((flags >> 1) & 0x03) > 0) off += 2; // packet id, present for QoS 1/2
  return { topic, payload: body.subarray(off) };
}

/** MQTT topic filter matching with + and # wildcards. */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split("/");
  const t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (i >= t.length) return false;
    if (f[i] !== "+" && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

export type MessageHandler = (topic: string, payload: Buffer) => void;

export interface ClientOptions {
  host?: string;
  port?: number;
  clientId?: string;
  username?: string;
  password?: string;
  keepaliveS?: number;
}

export class MqttClient {
  private sock!: Socket;
  private reader: PacketReader;
  private handlers: Array<{ filter: string; fn: MessageHandler }> = [];
  private nextId = 1;
  private pending = new Map<number, () => void>();
  private ping?: NodeJS.Timeout;

  private constructor() {
    this.reader = new PacketReader((p) => this.onPacket(p));
  }

  static connect(o: ClientOptions = {}): Promise<MqttClient> {
    const c = new MqttClient();
    return new Promise((resolve, reject) => {
      c.sock = tcpConnect(o.port ?? 1883, o.host ?? "localhost");
      c.sock.on("error", reject);
      c.sock.on("data", (d: Buffer) => c.reader.push(d));
      c.pending.set(0, () => {
        c.sock.off("error", reject);
        resolve(c);
      });
      c.sock.on("connect", () => {
        const keep = o.keepaliveS ?? 30;
        let flags = 0x02; // clean session
        const payload = [str(o.clientId ?? `crawl-${process.pid}-${Date.now() % 100000}`)];
        if (o.username) {
          flags |= 0x80;
          payload.push(str(o.username));
        }
        if (o.password) {
          flags |= 0x40;
          payload.push(str(o.password));
        }
        const vh = Buffer.concat([str("MQTT"), Buffer.from([4, flags, keep >> 8, keep & 0xff])]);
        c.sock.write(packet(PKT.CONNECT, 0, Buffer.concat([vh, ...payload])));
        c.ping = setInterval(() => c.sock.write(packet(PKT.PINGREQ, 0, Buffer.alloc(0))), keep * 500);
        c.ping.unref();
      });
    });
  }

  private onPacket(p: Packet) {
    if (p.type === PKT.CONNACK) {
      const code = p.body[1];
      if (code !== 0) {
        this.sock.destroy(new Error(`MQTT connection refused (code ${code})`));
        return;
      }
      this.pending.get(0)?.();
      this.pending.delete(0);
    } else if (p.type === PKT.SUBACK) {
      const id = p.body.readUInt16BE(0);
      this.pending.get(id)?.();
      this.pending.delete(id);
    } else if (p.type === PKT.PUBLISH) {
      const { topic, payload } = parsePublish(p.body, p.flags);
      for (const h of this.handlers) if (topicMatches(h.filter, topic)) h.fn(topic, payload);
    }
  }

  subscribe(filter: string, fn: MessageHandler): Promise<void> {
    this.handlers.push({ filter, fn });
    const id = this.nextId++;
    const body = Buffer.concat([Buffer.from([id >> 8, id & 0xff]), str(filter), Buffer.from([0])]);
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.sock.write(packet(PKT.SUBSCRIBE, 0x02, body));
    });
  }

  publish(topic: string, payload: string | Buffer): Promise<void> {
    const body = Buffer.concat([str(topic), Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8")]);
    return new Promise((resolve) => this.sock.write(packet(PKT.PUBLISH, 0, body), () => resolve()));
  }

  end(): Promise<void> {
    clearInterval(this.ping);
    return new Promise((resolve) => {
      this.sock.end(packet(PKT.DISCONNECT, 0, Buffer.alloc(0)), () => resolve());
    });
  }
}
