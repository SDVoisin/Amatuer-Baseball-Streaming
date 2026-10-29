import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { POSITIONS, type Lineups, type Position } from "@diamond/shared";
import { type GameDetail, type RosterPlayer, api } from "../api";
import { useSession } from "../session";

type Side = "away" | "home";
interface Slot {
  playerId: string;
  position: Position;
}

const FIELD_POSITIONS: Position[] = ["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];

function suggest(roster: RosterPlayer[]): { order: Slot[]; pitcherId: string } {
  const pitchers = roster.filter((p) => p.position === "P");
  const used = new Set<string>();
  const order: Slot[] = [];
  for (const pos of FIELD_POSITIONS) {
    const p = roster.find((r) => r.position === pos && !used.has(r.id));
    if (p) {
      used.add(p.id);
      order.push({ playerId: p.id, position: pos });
    }
  }
  for (const p of roster) {
    if (order.length >= 9) break;
    if (!used.has(p.id) && p.position !== "P") {
      used.add(p.id);
      order.push({ playerId: p.id, position: "DH" });
    }
  }
  // Not enough hitters for a DH: the starting pitcher bats (common in amateur ball).
  const pitcherId = pitchers[0]?.id ?? "";
  if (order.length < 9 && pitcherId) order.push({ playerId: pitcherId, position: "P" });
  return { order, pitcherId };
}

export function LineupsTab({ game }: { game: GameDetail }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const initial = (side: Side) => {
    const l = game.game.lineups;
    if (l) return { order: l[side] as Slot[], pitcherId: side === "away" ? l.awayPitcherId : l.homePitcherId };
    return suggest(game.rosters[side]);
  };
  const [state, setState] = useState({ away: initial("away"), home: initial("home") });

  const problems = (side: Side) => {
    const s = state[side];
    const team = (side === "away" ? game.awayTeam : game.homeTeam).shortName;
    const out: string[] = [];
    const ids = s.order.map((x) => x.playerId).filter(Boolean);
    if (ids.length < 9) out.push(`${team}: fill all nine spots in the batting order.`);
    if (new Set(ids).size !== ids.length) out.push(`${team}: a player is listed twice.`);
    const missing = FIELD_POSITIONS.filter((p) => !s.order.some((x) => x.position === p));
    if (missing.length) out.push(`${team}: no one is playing ${missing.join(", ")}.`);
    if (!s.pitcherId) out.push(`${team}: choose a starting pitcher.`);
    return out;
  };
  const allProblems = [...problems("away"), ...problems("home")];

  const save = useMutation({
    mutationFn: () => {
      const body: Lineups = {
        away: state.away.order,
        home: state.home.order,
        awayPitcherId: state.away.pitcherId,
        homePitcherId: state.home.pitcherId,
      };
      return api<{ logError: string | null }>(`/api/games/${game.game.id}/lineups`, { method: "PUT", body });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["game", game.game.id] });
      qc.invalidateQueries({ queryKey: ["log", game.game.id] });
      toast(r.logError ? `Lineups saved, but the log no longer replays: ${r.logError}` : "Lineups saved", Boolean(r.logError));
    },
    onError: (e) => toast((e as Error).message, true),
  });

  const column = (side: Side) => {
    const team = side === "away" ? game.awayTeam : game.homeTeam;
    const roster = game.rosters[side];
    const s = state[side];
    const setSlot = (i: number, patch: Partial<Slot>) =>
      setState((st) => {
        const order = [...st[side].order];
        while (order.length <= i) order.push({ playerId: "", position: "DH" });
        order[i] = { ...order[i]!, ...patch };
        return { ...st, [side]: { ...st[side], order } };
      });
    return (
      <section className="section">
        <h2 style={{ marginBottom: 12 }}>{team.name}</h2>
        {!roster.length && <div className="notice">This team has no players on its roster yet.</div>}
        <table className="runner-table">
          <tbody>
            {Array.from({ length: 9 }, (_, i) => {
              const slot = s.order[i];
              return (
                <tr key={i}>
                  <td className="num muted" style={{ width: 24 }}>
                    {i + 1}
                  </td>
                  <td>
                    <select aria-label={`${team.shortName} batter ${i + 1}`} value={slot?.playerId ?? ""} onChange={(e) => setSlot(i, { playerId: e.target.value })}>
                      <option value="">Choose a player…</option>
                      {roster.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.jersey ? `#${p.jersey} ` : ""}
                          {p.name}
                          {p.position ? ` (${p.position})` : ""}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td style={{ width: 90 }}>
                    <select aria-label={`${team.shortName} position ${i + 1}`} value={slot?.position ?? "DH"} onChange={(e) => setSlot(i, { position: e.target.value as Position })}>
                      {POSITIONS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <label className="field" style={{ marginTop: 12 }}>
          <span>Starting pitcher</span>
          <select value={s.pitcherId} onChange={(e) => setState((st) => ({ ...st, [side]: { ...st[side], pitcherId: e.target.value } }))}>
            <option value="">Choose…</option>
            {roster.map((p) => (
              <option key={p.id} value={p.id}>
                {p.jersey ? `#${p.jersey} ` : ""}
                {p.name}
                {p.position ? ` (${p.position})` : ""}
              </option>
            ))}
          </select>
        </label>
      </section>
    );
  };

  return (
    <>
      {game.game.lineups && (
        <div className="notice">
          Pitches are already logged against these lineups. Changing them re-runs the whole log, so make in-game changes as substitutions on the Tag tab instead.
        </div>
      )}
      <div className="grid-2">
        {column("away")}
        {column("home")}
      </div>
      {allProblems.length > 0 && (
        <ul className="muted" style={{ marginTop: 0 }}>
          {allProblems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      <button className="btn primary" type="button" disabled={allProblems.length > 0 || save.isPending} onClick={() => save.mutate()}>
        Save lineups
      </button>
    </>
  );
}
