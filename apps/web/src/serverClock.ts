/**
 * The platform's clock, as seen from this device. Live tagging stamps pitches against the field
 * server's clock (game clock 0 = when recording started), and both sides sync to the platform, so
 * a tablet with a slightly wrong clock still tags accurately.
 */
import { useEffect, useState } from "react";

let offset = 0;
let synced: Promise<void> | null = null;

async function sync() {
  let best: { rtt: number; off: number } | null = null;
  for (let i = 0; i < 4; i++) {
    const t0 = Date.now();
    const res = await fetch("/api/time", { credentials: "include" });
    const { serverTime } = (await res.json()) as { serverTime: number };
    const t1 = Date.now();
    const rtt = t1 - t0;
    const off = serverTime - (t0 + rtt / 2);
    if (!best || rtt < best.rtt) best = { rtt, off };
  }
  offset = best!.off;
}

export const serverNow = () => Date.now() + offset;

export function useServerClockSync() {
  const [ready, setReady] = useState(Boolean(synced));
  useEffect(() => {
    synced ??= sync().catch(() => {
      synced = null;
    });
    void synced.then(() => setReady(true));
    const t = setInterval(() => void sync().catch(() => {}), 5 * 60_000);
    return () => clearInterval(t);
  }, []);
  return ready;
}

/** Re-render on an interval (for clocks). */
export function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
