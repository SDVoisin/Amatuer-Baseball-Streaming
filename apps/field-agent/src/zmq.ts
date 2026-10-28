/**
 * Minimal ZeroMQ (ZMTP 3.0, NULL security) REQ client — just enough to send commands to FFmpeg's
 * `zmq`/`azmq` filters, which is how the program feed switches cameras without a glitch.
 * One request at a time per connection, as REQ sockets require.
 */
import net from "node:net";

function frame(body: Buffer, flags: number): Buffer {
  if (body.length < 256) return Buffer.concat([Buffer.from([flags, body.length]), body]);
  const head = Buffer.alloc(9);
  head[0] = flags | 0x02;
  head.writeBigUInt64BE(BigInt(body.length), 1);
  return Buffer.concat([head, body]);
}

function greeting(): Buffer {
  const g = Buffer.alloc(64);
  g[0] = 0xff;
  g[9] = 0x7f;
  g[10] = 3; // version 3.0
  g[11] = 0;
  g.write("NULL", 12, "ascii");
  return g;
}

function readyCommand(): Buffer {
  const name = Buffer.from("READY");
  const prop = Buffer.from("Socket-Type");
  const val = Buffer.from("REQ");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(val.length);
  const body = Buffer.concat([Buffer.from([name.length]), name, Buffer.from([prop.length]), prop, len, val]);
  return frame(body, 0x04);
}

/** Parse complete frames from a buffer. Returns frames and leftover bytes. */
function parseFrames(buf: Buffer): { frames: { flags: number; body: Buffer }[]; rest: Buffer } {
  const frames: { flags: number; body: Buffer }[] = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const flags = buf[off]!;
    let size: number;
    let head: number;
    if (flags & 0x02) {
      if (off + 9 > buf.length) break;
      size = Number(buf.readBigUInt64BE(off + 1));
      head = 9;
    } else {
      size = buf[off + 1]!;
      head = 2;
    }
    if (off + head + size > buf.length) break;
    frames.push({ flags, body: buf.subarray(off + head, off + head + size) });
    off += head + size;
  }
  return { frames, rest: buf.subarray(off) };
}

/** Send one command (e.g. "streamselect@sel map 2") and wait for FFmpeg's reply ("0 Success"). */
export function zmqRequest(port: number, message: string, timeoutMs = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let buf: Buffer = Buffer.alloc(0);
    let stage: "greeting" | "ready" | "reply" = "greeting";
    const parts: string[] = [];
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("ZeroMQ request timed out"));
    }, timeoutMs);
    const finish = (err: Error | null, value?: string) => {
      clearTimeout(timer);
      sock.end();
      if (err) reject(err);
      else resolve(value ?? "");
    };
    sock.on("error", (e) => finish(e));
    sock.on("connect", () => sock.write(greeting()));
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greeting") {
        if (buf.length < 64) return;
        buf = buf.subarray(64);
        sock.write(readyCommand());
        stage = "ready";
      }
      const { frames, rest } = parseFrames(buf);
      buf = rest;
      for (const f of frames) {
        if (stage === "ready" && f.flags & 0x04) {
          // Peer's READY: now send the request (empty delimiter + message).
          sock.write(Buffer.concat([frame(Buffer.alloc(0), 0x01), frame(Buffer.from(message), 0x00)]));
          stage = "reply";
          continue;
        }
        if (stage === "reply" && !(f.flags & 0x04)) {
          if (f.body.length) parts.push(f.body.toString());
          if (!(f.flags & 0x01)) return finish(null, parts.join(" "));
        }
      }
    });
  });
}
