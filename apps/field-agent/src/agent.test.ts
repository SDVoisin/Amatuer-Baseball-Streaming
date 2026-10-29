import net from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { buildEventPlaylist, parseVolume, playlistSegments } from "./ffmpeg.js";
import { relayFailure, videoSelectChain } from "./production.js";
import { zmqRequest } from "./zmq.js";

/** A tiny ZMTP 3.0 REP peer that answers like FFmpeg's zmq filter. */
function fakeFfmpegZmq(port: number, onCommand: (cmd: string) => string) {
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let greeted = false;
    let ready = false;
    sock.write(Buffer.concat([Buffer.from([0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0x7f, 3, 0]), Buffer.from("NULL".padEnd(20, "\0")), Buffer.alloc(32)]));
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (!greeted) {
        if (buf.length < 64) return;
        buf = buf.subarray(64);
        greeted = true;
      }
      while (buf.length >= 2) {
        const flags = buf[0]!;
        const size = buf[1]!;
        if (buf.length < 2 + size) return;
        const body = buf.subarray(2, 2 + size);
        buf = buf.subarray(2 + size);
        if (flags & 0x04) {
          if (!ready) {
            // Reply with our own READY (Socket-Type REP).
            const name = Buffer.from("READY");
            const prop = Buffer.from("Socket-Type");
            const val = Buffer.from("REP");
            const len = Buffer.alloc(4);
            len.writeUInt32BE(val.length);
            const b = Buffer.concat([Buffer.from([name.length]), name, Buffer.from([prop.length]), prop, len, val]);
            sock.write(Buffer.concat([Buffer.from([0x04, b.length]), b]));
            ready = true;
          }
          continue;
        }
        if (size === 0) continue; // REQ delimiter
        const reply = Buffer.from(onCommand(body.toString()));
        sock.write(Buffer.concat([Buffer.from([0x01, 0]), Buffer.from([0x00, reply.length]), reply]));
      }
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

describe("ZeroMQ client", () => {
  const received: string[] = [];
  const server = fakeFfmpegZmq(5599, (cmd) => {
    received.push(cmd);
    return cmd.startsWith("streamselect@sel map") ? "0 Success" : "-22 Invalid argument";
  });
  afterAll(() => server.close());

  it("sends a switch command and reads FFmpeg's reply", async () => {
    expect(await zmqRequest(5599, "streamselect@sel map 2")).toBe("0 Success");
    expect(received).toEqual(["streamselect@sel map 2"]);
  });

  it("returns errors from FFmpeg", async () => {
    expect(await zmqRequest(5599, "nope 1")).toBe("-22 Invalid argument");
  });

  it("fails cleanly when nothing is listening", async () => {
    await expect(zmqRequest(5598, "x", 500)).rejects.toThrow();
  });
});

describe("playlists and levels", () => {
  it("reads segments from an HLS playlist and rebuilds an EVENT playlist", () => {
    const m3u8 = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.000000,\nseg_00000.ts\n#EXTINF:1.966667,\nseg_00001.ts\n";
    const segs = playlistSegments(m3u8);
    expect(segs).toEqual([
      { file: "seg_00000.ts", duration: 2 },
      { file: "seg_00001.ts", duration: 1.966667 },
    ]);
    const out = buildEventPlaylist(segs, true);
    expect(out).toContain("#EXT-X-PLAYLIST-TYPE:EVENT");
    expect(out).toContain("#EXT-X-ENDLIST");
    expect(playlistSegments(out)).toEqual(segs);
  });

  it("parses audio levels from volumedetect", () => {
    expect(parseVolume("[Parsed_volumedetect_0] mean_volume: -23.4 dB\n[Parsed_volumedetect_0] max_volume: -3.0 dB")).toEqual({ mean: -23.4, peak: -3 });
    expect(parseVolume("mean_volume: -inf dB")).toEqual({ mean: -91, peak: null });
  });
});

describe("stream destinations", () => {
  it("explains why a destination dropped in plain words", () => {
    expect(relayFailure("[tcp @ 0x1] Connection to tcp://127.0.0.1:1935 failed: Connection refused\nError opening output files: Connection refused")).toMatch(/refused the connection/);
    expect(relayFailure("[flv @ 0x1] Failed to update header with correct filesize.")).toMatch(/closed the connection/);
    expect(relayFailure("[rtmp @ 0x1] Server error: 403 Forbidden")).toMatch(/stream key/);
    expect(relayFailure("something new")).toBe("Stream stopped reaching this destination.");
  });
});

describe("program mixer", () => {
  it("only uses the live camera switch when there's more than one camera", () => {
    expect(videoSelectChain(1, 0, true)).toBe("[v0]null");
    expect(videoSelectChain(3, 1, true)).toMatch(/^\[v0\]\[v1\]\[v2\]streamselect@sel=inputs=3:map=1,zmq=/);
    expect(videoSelectChain(3, 2, false)).toBe("[v2]null");
  });
});
