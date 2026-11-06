/**
 * Plate discipline on a player's profile, from every charted pitch in games, practices and
 * bullpens: the GLC Pitch Tracker's numbers (PD score, chase, zone swing, whiff, CSW), by count
 * and per game, with a decision plot and a zone heat map. A pitcher sees the same from the mound.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  type Discipline,
  LEVERAGE_GROUPS,
  PITCH_COLORS,
  PITCH_TYPE_SHORT,
  type PitchType,
  countLeverage,
  formatPct,
  isCsw,
  isSwing,
  isWhiff,
  summarizeDiscipline,
} from "@diamond/shared";
import { api } from "../api";
import { DecisionPlot, type HeatMetric, ZoneHeatMap } from "../components/Discipline";
import { type Series, TrendChart } from "../components/DevCharts";
import { formatDay } from "../dev/types";
import { label } from "../format";

interface LoggedPitch {
  id: string;
  gameId: string;
  date: string;
  recordingType: string;
  opponent: string | null;
  paIndex: number;
  pitchOfPa: number;
  x: number | null;
  y: number | null;
  result: string;
  balls: number;
  strikes: number;
  pitchType: string | null;
  velo: number | null;
  batterHand: string | null;
  pitcherHand: string | null;
  outcome: string | null;
}

type Role = "batter" | "pitcher";
const GROUPS: { key: string; label: string; types: string[] | null }[] = [
  { key: "all", label: "All pitches", types: null },
  { key: "fast", label: "Fastballs", types: ["fastball", "sinker", "cutter"] },
  { key: "break", label: "Breaking balls", types: ["slider", "sweeper", "curveball"] },
  { key: "off", label: "Off-speed", types: ["changeup", "splitter", "knuckleball"] },
];
const SOURCES = [
  { key: "all", label: "Games and practice" },
  { key: "game", label: "Games" },
  { key: "practice", label: "Practice and bullpens" },
] as const;

/** A game's local calendar day (games are stored as instants; an evening game is still that day). */
const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const pct = (v: number | null) => formatPct(v, 1).replace("-", "–");
const pd = (v: number | null) => (v === null ? "–" : v.toFixed(1));

const HEAT: Record<Role, HeatMetric[]> = {
  batter: [
    { key: "swing", label: "Swing rate", base: "pitches", n: (c) => c.length, value: (c) => c.filter((p) => isSwing(p.result)).length / c.length },
    {
      key: "whiff",
      label: "Whiff rate",
      base: "swings",
      n: (c) => c.filter((p) => isSwing(p.result)).length,
      value: (c) => {
        const sw = c.filter((p) => isSwing(p.result));
        return sw.length ? sw.filter((p) => isWhiff(p.result)).length / sw.length : null;
      },
    },
    { key: "seen", label: "Share of pitches seen", base: "pitches", n: (c) => c.length, value: (c, all) => c.length / all },
  ],
  pitcher: [
    { key: "seen", label: "Share of pitches thrown", base: "pitches", n: (c) => c.length, value: (c, all) => c.length / all },
    {
      key: "whiff",
      label: "Whiff rate",
      base: "swings",
      n: (c) => c.filter((p) => isSwing(p.result)).length,
      value: (c) => {
        const sw = c.filter((p) => isSwing(p.result));
        return sw.length ? sw.filter((p) => isWhiff(p.result)).length / sw.length : null;
      },
    },
    { key: "csw", label: "Called + swinging strike rate", base: "pitches", n: (c) => c.length, value: (c) => c.filter((p) => isCsw(p.result)).length / c.length },
  ],
};

const usePitchLog = (playerId: string, role: Role) =>
  useQuery({
    queryKey: ["pitch-log", playerId, role],
    queryFn: () => api<{ pitches: LoggedPitch[] }>(`/api/players/${playerId}/pitch-log?role=${role}`),
  });

/** The profile tab: the player at the plate, then on the mound when he pitches. */
export function DisciplineTab({ playerId }: { playerId: string }) {
  const bat = usePitchLog(playerId, "batter");
  const pitch = usePitchLog(playerId, "pitcher");
  if (bat.error || pitch.error) return <p className="error-text">{((bat.error ?? pitch.error) as Error).message}</p>;
  if (!bat.data || !pitch.data) return <p className="muted">Loading pitches…</p>;
  if (!bat.data.pitches.length && !pitch.data.pitches.length)
    return <div className="empty">Plate discipline shows up once this player's pitches are charted in the tagging console, in games, practices or bullpens.</div>;
  return (
    <>
      {bat.data.pitches.length > 0 && <PlayerDiscipline playerId={playerId} role="batter" />}
      {pitch.data.pitches.length > 0 && <PlayerDiscipline playerId={playerId} role="pitcher" />}
    </>
  );
}

export function PlayerDiscipline({ playerId, role }: { playerId: string; role: Role }) {
  const q = usePitchLog(playerId, role);
  const [source, setSource] = useState<(typeof SOURCES)[number]["key"]>("all");
  const [group, setGroup] = useState("all");
  const [hand, setHand] = useState("");
  const [heat, setHeat] = useState(HEAT[role][0]!.key);
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading pitches…</p>;
  const all = q.data.pitches.map((p) => ({ ...p, date: localDay(p.date) }));
  if (!all.length) return null;

  const handOf = (p: LoggedPitch) => (role === "batter" ? p.pitcherHand : p.batterHand);
  const types = GROUPS.find((g) => g.key === group)?.types;
  const pitches = all.filter(
    (p) =>
      (source === "all" || (source === "game") === (p.recordingType === "game")) &&
      (!types || (p.pitchType && types.includes(p.pitchType))) &&
      (!hand || handOf(p) === hand),
  );
  const hasPractice = all.some((p) => p.recordingType !== "game");
  const hands = [...new Set(all.map(handOf).filter(Boolean))] as string[];
  const d = summarizeDiscipline(pitches);
  const metric = HEAT[role].find((m) => m.key === heat) ?? HEAT[role][0]!;
  const who = role === "batter" ? "At the plate" : "On the mound";


  return (
    <section className="section discipline">
      <div className="page-head" style={{ marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>{who}</h2>
      </div>
      <div className="filter-bar">
        {hasPractice && (
          <div className="chip-row" role="group" aria-label="Which sessions">
            {SOURCES.map((s) => (
              <button key={s.key} type="button" className="chip" aria-pressed={source === s.key} onClick={() => setSource(s.key)}>
                {s.label}
              </button>
            ))}
          </div>
        )}
        <div className="chip-row" role="group" aria-label="Pitch types">
          {GROUPS.map((g) => (
            <button key={g.key} type="button" className="chip" aria-pressed={group === g.key} onClick={() => setGroup(g.key)}>
              {g.label}
            </button>
          ))}
        </div>
        {hands.length > 1 && (
          <div className="chip-row" role="group" aria-label={role === "batter" ? "Pitcher's hand" : "Batter's side"}>
            <button type="button" className="chip" aria-pressed={!hand} onClick={() => setHand("")}>
              {role === "batter" ? "All pitchers" : "All batters"}
            </button>
            {hands.sort().reverse().map((h) => (
              <button key={h} type="button" className="chip" aria-pressed={hand === h} onClick={() => setHand(h)}>
                {role === "batter" ? `vs ${h}HP` : `vs ${h}HH`}
              </button>
            ))}
          </div>
        )}
      </div>

      {!pitches.length ? (
        <div className="empty">No charted pitches match these filters.</div>
      ) : (
        <>
          <Tiles d={d} role={role} pitches={pitches} />
          {d.located < d.pitches && (
            <p className="muted" style={{ fontSize: 13, margin: "8px 0 0" }}>
              {d.pitches - d.located} of {d.pitches} pitches have no location charted, so they count toward swing, whiff and CSW rates but not the zone-based ones.
            </p>
          )}
          <div className="grid-2" style={{ marginTop: 16 }}>
            <div className="panel">
              <h3>{role === "batter" ? "Swing decisions" : "Hitters' decisions"}</h3>
              <DecisionPlot pitches={pitches} label="Each charted pitch, coloured by the hitter's swing decision" />
            </div>
            <div className="panel">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                <h3 style={{ margin: 0 }}>Zone heat map</h3>
                <select aria-label="Heat map measure" value={metric.key} onChange={(e) => setHeat(e.target.value)}>
                  {HEAT[role].map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <ZoneHeatMap pitches={pitches} metric={metric} label={`${metric.label} by zone area`} />
            </div>
          </div>
          <div className="grid-2" style={{ marginTop: 16 }}>
            <Leverage pitches={pitches} role={role} />
            {role === "pitcher" ? <ByPitchType pitches={pitches} /> : <ByGame pitches={pitches} role={role} />}
          </div>
          {role === "pitcher" && (
            <div style={{ marginTop: 16 }}>
              <ByGame pitches={pitches} role={role} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Tiles({ d, role, pitches }: { d: Discipline; role: Role; pitches: LoggedPitch[] }) {
  const firsts = pitches.filter((p) => p.balls === 0 && p.strikes === 0);
  const fps = firsts.length ? firsts.filter((p) => p.result !== "ball" && p.result !== "hit_by_pitch").length / firsts.length : null;
  const tiles: [string, string, string][] =
    role === "batter"
      ? [
          [pd(d.pdScore), "PD score", "Good decisions (zone swings and takes off the plate) out of all decisions"],
          [pct(d.chasePct), "Chase rate", "Swings at pitches out of the zone"],
          [pct(d.zoneSwingPct), "Zone swing rate", "Swings at strikes"],
          [pct(d.whiffPct), "Whiff rate", "Misses per swing"],
          [pct(d.zoneContactPct), "Zone contact", "Contact on swings at strikes"],
          [String(d.pitches), "Pitches seen", ""],
        ]
      : [
          [pct(d.zonePct), "Zone rate", "Pitches in the strike zone"],
          [pct(fps), "First-pitch strikes", "0-0 pitches that weren't balls"],
          [pct(d.chasePct), "Chase rate", "Hitters' swings at pitches out of the zone"],
          [pct(d.whiffPct), "Whiff rate", "Misses per swing"],
          [pct(d.cswPct), "CSW rate", "Called and swinging strikes per pitch"],
          [String(d.pitches), "Pitches thrown", ""],
        ];
  return (
    <div className="stat-tiles">
      {tiles.map(([v, l, help]) => (
        <div key={l} className="tile" title={help || undefined}>
          <b className="num">{v}</b>
          <span>{l}</span>
        </div>
      ))}
    </div>
  );
}

function Leverage({ pitches, role }: { pitches: LoggedPitch[]; role: Role }) {
  const rows = LEVERAGE_GROUPS.map((g) => ({ g, d: summarizeDiscipline(pitches.filter((p) => countLeverage(p.balls, p.strikes) === g.key)) }));
  return (
    <div className="panel">
      <h3>By count</h3>
      <div className="table-scroll">
        <table className="stats">
          <thead>
            <tr>
              <th className="text">Count</th>
              <th>Pitches</th>
              {role === "pitcher" && <th>Zone</th>}
              <th>Swing</th>
              <th>Chase</th>
              <th>Whiff</th>
              {role === "batter" ? <th title="PD score">PD</th> : <th>CSW</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ g, d }) => (
              <tr key={g.key}>
                <td className="text">
                  {g.label}
                  <small className="muted" style={{ display: "block" }}>
                    {g.counts}
                  </small>
                </td>
                <td>{d.pitches}</td>
                {role === "pitcher" && <td>{pct(d.zonePct)}</td>}
                <td>{pct(d.swingPct)}</td>
                <td>{pct(d.chasePct)}</td>
                <td>{pct(d.whiffPct)}</td>
                {role === "batter" ? <td>{pd(d.pdScore)}</td> : <td>{pct(d.cswPct)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ByPitchType({ pitches }: { pitches: LoggedPitch[] }) {
  const types = [...new Set(pitches.map((p) => p.pitchType ?? "unknown"))];
  const rows = types
    .map((t) => {
      const mine = pitches.filter((p) => (p.pitchType ?? "unknown") === t);
      const velos = mine.map((p) => p.velo).filter((v): v is number => v != null);
      return {
        t,
        short: PITCH_TYPE_SHORT[t as PitchType] ?? "–",
        n: mine.length,
        d: summarizeDiscipline(mine),
        avg: velos.length ? velos.reduce((a, b) => a + b, 0) / velos.length : null,
        max: velos.length ? Math.max(...velos) : null,
      };
    })
    .sort((a, b) => b.n - a.n);
  return (
    <div className="panel">
      <h3>By pitch type</h3>
      <div className="table-scroll">
        <table className="stats">
          <thead>
            <tr>
              <th className="text">Pitch</th>
              <th>Thrown</th>
              <th>Velo</th>
              <th>Top</th>
              <th>Zone</th>
              <th>Whiff</th>
              <th>CSW</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.t}>
                <td className="text">
                  <i style={{ display: "inline-block", width: 10, height: 10, borderRadius: "50%", marginRight: 6, background: PITCH_COLORS[r.short] ?? "#7a7f87" }} aria-hidden="true" />
                  {r.t === "unknown" ? "Not typed" : label(r.t)}
                </td>
                <td>
                  {r.n} <small className="muted">{((r.n / pitches.length) * 100).toFixed(0)}%</small>
                </td>
                <td>{r.avg === null ? "–" : r.avg.toFixed(1)}</td>
                <td>{r.max === null ? "–" : Math.round(r.max)}</td>
                <td>{pct(r.d.zonePct)}</td>
                <td>{pct(r.d.whiffPct)}</td>
                <td>{pct(r.d.cswPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ByGame({ pitches, role }: { pitches: LoggedPitch[]; role: Role }) {
  const games = [...new Map(pitches.map((p) => [p.gameId, p])).values()].map((g) => {
    const mine = pitches.filter((p) => p.gameId === g.gameId);
    return { id: g.gameId, date: g.date, opponent: g.opponent, type: g.recordingType, d: summarizeDiscipline(mine) };
  });
  // Only games with a real sample go on the chart; one or two pitches would swing it wildly.
  const charted = games.filter((g) => g.d.located >= 10);
  const trend: Series[] =
    role === "batter"
      ? [
          { label: "PD score", color: "#14223f", points: charted.filter((g) => g.d.pdScore !== null).map((g) => ({ date: g.date, value: g.d.pdScore!, note: g.opponent ?? undefined })) },
          { label: "Chase rate", color: "#e07b00", points: charted.filter((g) => g.d.chasePct !== null).map((g) => ({ date: g.date, value: g.d.chasePct! * 100, note: g.opponent ?? undefined })) },
        ]
      : [
          { label: "Zone rate", color: "#14223f", points: charted.filter((g) => g.d.zonePct !== null).map((g) => ({ date: g.date, value: g.d.zonePct! * 100 })) },
          { label: "CSW rate", color: "#d31729", points: charted.filter((g) => g.d.cswPct !== null).map((g) => ({ date: g.date, value: g.d.cswPct! * 100 })) },
        ];
  return (
    <div className="panel">
      <h3>Game by game</h3>
      {trend.some((s) => s.points.length > 1) && (
        <div style={{ maxWidth: 640 }}>
          <TrendChart label={role === "batter" ? "PD score and chase rate by game" : "Zone and CSW rate by game"} unit="%" decimals={0} height={180} series={trend.filter((s) => s.points.length)} />
          <p className="muted" style={{ fontSize: 13, margin: "4px 0 8px" }}>
            Games with at least 10 charted pitches.
          </p>
        </div>
      )}
      <div className="table-scroll">
        <table className="stats">
          <thead>
            <tr>
              <th className="text">Date</th>
              <th className="text">Opponent</th>
              <th>Pitches</th>
              {role === "batter" ? (
                <>
                  <th title="PD score">PD</th>
                  <th>Chase</th>
                  <th>Z-swing</th>
                  <th>Whiff</th>
                </>
              ) : (
                <>
                  <th>Zone</th>
                  <th>Chase</th>
                  <th>Whiff</th>
                  <th>CSW</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {games
              .slice()
              .reverse()
              .map((g) => (
                <tr key={g.id}>
                  <td className="text">{formatDay(g.date, { month: "short", day: "numeric", year: "numeric" })}</td>
                  <td className="text">
                    {g.type === "game" ? g.opponent ?? "–" : label(g.type)}
                  </td>
                  <td>{g.d.pitches}</td>
                  {role === "batter" ? (
                    <>
                      <td>{pd(g.d.pdScore)}</td>
                      <td>{pct(g.d.chasePct)}</td>
                      <td>{pct(g.d.zoneSwingPct)}</td>
                      <td>{pct(g.d.whiffPct)}</td>
                    </>
                  ) : (
                    <>
                      <td>{pct(g.d.zonePct)}</td>
                      <td>{pct(g.d.chasePct)}</td>
                      <td>{pct(g.d.whiffPct)}</td>
                      <td>{pct(g.d.cswPct)}</td>
                    </>
                  )}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
