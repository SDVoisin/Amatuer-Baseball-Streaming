/** Talks to the league platform with this field server's device token, and keeps clocks in sync. */
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";

export class Api {
  /** server time − local time, in ms (so serverNow() = Date.now() + offset). */
  private clockOffset = 0;

  constructor(
    public readonly baseUrl: string,
    private readonly token: string,
  ) {}

  serverNow() {
    return Date.now() + this.clockOffset;
  }

  /** Convert a local timestamp (e.g. a file's modification time) to server time. */
  toServer(localMs: number) {
    return localMs + this.clockOffset;
  }

  async syncClock() {
    // A few round trips; keep the one with the shortest delay (least network jitter).
    let best: { rtt: number; offset: number } | null = null;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const { serverTime } = await this.json<{ serverTime: number }>("GET", "/api/time");
      const t1 = Date.now();
      const rtt = t1 - t0;
      const offset = serverTime - (t0 + rtt / 2);
      if (!best || rtt < best.rtt) best = { rtt, offset };
    }
    this.clockOffset = best!.offset;
    return best!;
  }

  async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined && { "content-type": "application/json" }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw Object.assign(new Error(data.error ?? `${method} ${path} failed (${res.status})`), { status: res.status });
    return data as T;
  }

  /** PUT a file or buffer as raw bytes. */
  async putBytes(path: string, data: Buffer | string, query = ""): Promise<unknown> {
    const body = typeof data === "string" ? await fs.readFile(data) : data;
    const res = await fetch(this.baseUrl + path + query, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/octet-stream" },
      body,
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(text || `PUT ${path} failed (${res.status})`), { status: res.status });
    return text ? JSON.parse(text) : {};
  }

  /** Upload part of a file (for resumable uploads) without loading the whole file. */
  async putRange(path: string, file: string, start: number, end: number): Promise<{ receivedBytes: number }> {
    const stream = createReadStream(file, { start, end: end - 1 });
    const res = await fetch(`${this.baseUrl}${path}?offset=${start}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/octet-stream" },
      body: stream as unknown as ReadableStream,
      // Node's fetch needs this to send a stream body.
      duplex: "half",
    } as RequestInit);
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw Object.assign(new Error(data.error ?? `Upload failed (${res.status})`), { status: res.status });
    return data;
  }

  /** Measure upload speed by sending `bytes` of filler. */
  async speedTest(bytes = 8 * 1024 * 1024): Promise<number> {
    const body = Buffer.alloc(bytes, 0x61);
    const t0 = Date.now();
    await fetch(`${this.baseUrl}/api/field/speedtest`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/octet-stream" },
      body,
    }).then((r) => r.text());
    const sec = Math.max(0.001, (Date.now() - t0) / 1000);
    return Math.round((bytes * 8) / 1000 / sec); // kbps
  }
}
