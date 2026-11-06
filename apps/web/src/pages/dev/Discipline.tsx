/**
 * Plate discipline across the organization: every rostered hitter (or pitcher) side by side, from
 * all their charted pitches. Sort by any column; click a name for the player's full breakdown.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { type Discipline, formatPct } from "@diamond/shared";
import { api } from "../../api";
import { type DevPlayer, type DevTeam, fullName } from "../../dev/types";
import { TeamChips, useRoster } from "./common";

type Row = Discipline & { player: DevPlayer; games: number; fbVeloAvg: number | null; fbVeloMax: number | null };
type Role = "batter" | "pitcher";
type Col = { key: string; label: string; title: string; get: (r: Row) => number | null; fmt: (v: number | null) => string; lowerIsBetter?: boolean };

const pct = (v: number | null) => formatPct(v, 1).replace("-", "–");
const COLS: Record<Role, Col[]> = {
  batter: [
    { key: "pd", label: "PD", title: "PD score: good decisions out of all decisions", get: (r) => r.pdScore, fmt: (v) => (v === null ? "–" : v.toFixed(1)) },
    { key: "chase", label: "Chase", title: "Swings at pitches out of the zone", get: (r) => r.chasePct, fmt: pct, lowerIsBetter: true },
    { key: "zswing", label: "Z-swing", title: "Swings at strikes", get: (r) => r.zoneSwingPct, fmt: pct },
    { key: "whiff", label: "Whiff", title: "Misses per swing", get: (r) => r.whiffPct, fmt: pct, lowerIsBetter: true },
    { key: "zcon", label: "Z-contact", title: "Contact on swings at strikes", get: (r) => r.zoneContactPct, fmt: pct },
    { key: "csw", label: "CSW", title: "Called and swinging strikes per pitch", get: (r) => r.cswPct, fmt: pct, lowerIsBetter: true },
  ],
  pitcher: [
    { key: "zone", label: "Zone", title: "Pitches in the zone", get: (r) => r.zonePct, fmt: pct },
    { key: "chase", label: "Chase", title: "Hitters' swings at pitches out of the zone", get: (r) => r.chasePct, fmt: pct },
    { key: "whiff", label: "Whiff", title: "Misses per swing", get: (r) => r.whiffPct, fmt: pct },
    { key: "csw", label: "CSW", title: "Called and swinging strikes per pitch", get: (r) => r.cswPct, fmt: pct },
    { key: "fb", label: "FB velo", title: "Average fastball velocity", get: (r) => r.fbVeloAvg, fmt: (v) => (v === null ? "–" : v.toFixed(1)) },
    { key: "fbmax", label: "FB top", title: "Fastest fastball", get: (r) => r.fbVeloMax, fmt: (v) => (v === null ? "–" : String(Math.round(v))) },
  ],
};

export function DisciplinePage() {
  const roster = useRoster();
  const [teamId, setTeamId] = useState("");
  const [role, setRole] = useState<Role>("batter");
  const [type, setType] = useState<"all" | "game" | "practice">("all");
  const [min, setMin] = useState(20);
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: "pd", desc: true });
  const q = useQuery({
    queryKey: ["dev-discipline", role, teamId, type],
    queryFn: () => api<{ teams: DevTeam[]; rows: Row[] }>(`/api/dev/discipline?role=${role}&type=${type}${teamId ? `&teamId=${teamId}` : ""}`),
  });
  const cols = COLS[role];
  const col = cols.find((c) => c.key === sort.key) ?? cols[0]!;
  const team = new Map((q.data?.teams ?? []).map((t) => [t.id, t.name]));
  const rows = (q.data?.rows ?? [])
    .filter((r) => r.pitches >= min)
    .sort((a, b) => {
      const [x, y] = [col.get(a), col.get(b)];
      if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
      return sort.desc ? y - x : x - y;
    });
  const hidden = (q.data?.rows.length ?? 0) - rows.length;
  const pickRole = (r: Role) => {
    setRole(r);
    setSort({ key: COLS[r][0]!.key, desc: true });
  };
  const sortBy = (c: Col) => setSort((s) => (s.key === c.key ? { key: c.key, desc: !s.desc } : { key: c.key, desc: !c.lowerIsBetter }));

  return (
    <>
      <p className="muted" style={{ margin: "0 0 12px", maxWidth: 680 }}>
        From every pitch charted in the tagging console. PD score counts zone swings and takes off the plate as good decisions; chases and taken strikes as bad ones.
      </p>
      <div className="filter-bar">
        <div className="chip-row" role="group" aria-label="Hitters or pitchers">
          <button type="button" className="chip" aria-pressed={role === "batter"} onClick={() => pickRole("batter")}>
            Hitters
          </button>
          <button type="button" className="chip" aria-pressed={role === "pitcher"} onClick={() => pickRole("pitcher")}>
            Pitchers
          </button>
        </div>
        <div className="chip-row" role="group" aria-label="Which sessions">
          {(
            [
              ["all", "Games and practice"],
              ["game", "Games"],
              ["practice", "Practice and bullpens"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" className="chip" aria-pressed={type === k} onClick={() => setType(k)}>
              {l}
            </button>
          ))}
        </div>
        <label className="row" style={{ gap: 6, fontSize: 14 }}>
          At least
          <select value={min} onChange={(e) => setMin(Number(e.target.value))}>
            {[1, 10, 20, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          pitches
        </label>
      </div>
      <div style={{ marginBottom: 12 }}>
        <TeamChips roster={roster.data} value={teamId} onChange={setTeamId} />
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.error && <p className="error-text">{(q.error as Error).message}</p>}
      {q.data && !rows.length && (
        <div className="empty">
          {q.data.rows.length
            ? `No ${role === "batter" ? "hitters" : "pitchers"} with ${min} or more charted pitches. Lower the minimum to see everyone.`
            : `No charted pitches for ${role === "batter" ? "these hitters" : "these pitchers"} yet. They come from games, practices and bullpens tagged in the tagging console.`}
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="table-scroll">
            <table className="stats">
              <thead>
                <tr>
                  <th className="text">{role === "batter" ? "Hitter" : "Pitcher"}</th>
                  <th className="text">Team</th>
                  <th>Pitches</th>
                  {cols.map((c) => (
                    <th key={c.key} title={c.title} aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : undefined}>
                      <button type="button" className="th-sort" onClick={() => sortBy(c)}>
                        {c.label}
                        {sort.key === c.key ? (sort.desc ? " ▾" : " ▴") : ""}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.player.id}>
                    <td className="text">
                      <Link to={`/players/${r.player.id}/discipline`}>{fullName(r.player)}</Link>
                    </td>
                    <td className="text">{team.get(r.player.teamId ?? "") ?? ""}</td>
                    <td>
                      {r.pitches}{" "}
                      <small className="muted">
                        in {r.games} {type === "game" ? (r.games === 1 ? "game" : "games") : r.games === 1 ? "session" : "sessions"}
                      </small>
                    </td>
                    {cols.map((c) => (
                      <td key={c.key}>{c.fmt(c.get(r))}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hidden > 0 && (
            <p className="muted" style={{ fontSize: 13 }}>
              {hidden} more with fewer than {min} pitches.
            </p>
          )}
        </>
      )}
    </>
  );
}
