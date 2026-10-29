/** Display helpers shared across pages. */

export const label = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");

export const OUTCOME_SHORT: Record<string, string> = {
  single: "1B",
  double: "2B",
  triple: "3B",
  home_run: "HR",
  walk: "BB",
  intentional_walk: "IBB",
  hit_by_pitch: "HBP",
  strikeout_swinging: "K",
  strikeout_looking: "Kc",
  strikeout_reached: "K+",
  groundout: "GO",
  flyout: "FO",
  lineout: "LO",
  popout: "PO",
  sac_fly: "SF",
  sac_bunt: "SH",
  fielders_choice: "FC",
  double_play: "DP",
  triple_play: "TP",
  reached_on_error: "E",
  catcher_interference: "CI",
};

export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  return new Date(iso).toLocaleDateString(undefined, opts);
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Game-clock ms to h:mm:ss.t */
export function clock(ms: number | null | undefined, tenths = false) {
  if (ms === null || ms === undefined) return "–";
  const neg = ms < 0;
  let s = Math.abs(ms) / 1000;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const sec = tenths ? s.toFixed(1).padStart(4, "0") : String(Math.floor(s)).padStart(2, "0");
  return `${neg ? "-" : ""}${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${sec}`;
}

export const avg = (v: number | null | undefined) => {
  if (v === null || v === undefined) return "–";
  const s = v.toFixed(3);
  return s.startsWith("0") ? s.slice(1) : s;
};
export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(d)}%`);
export const fixed = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "–" : v.toFixed(d));

export const height = (inches: number | null | undefined) => (inches ? `${Math.floor(inches / 12)}′${inches % 12}″` : null);

export const ANGLE_NAMES: Record<string, string> = {
  cf: "Center field",
  high_home: "High home",
  open_1b: "1B side",
  open_3b: "3B side",
  program: "Stream (program feed)",
  other: "Other",
};

export const halfArrow = (half: string | null | undefined) => (half === "top" ? "▲" : "▼");
