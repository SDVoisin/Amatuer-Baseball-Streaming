/** Pieces shared by the development screens. */
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";
import { type DevPlayer, type DevRoster, fullName } from "../../dev/types";

export function useRoster() {
  return useQuery({ queryKey: ["dev-roster"], queryFn: () => api<DevRoster>("/api/dev/roster"), staleTime: 60_000 });
}

/** Filter chips: all teams, or one. */
export function TeamChips({ roster, value, onChange }: { roster: DevRoster | undefined; value: string; onChange: (teamId: string) => void }) {
  if (!roster || roster.teams.length < 2) return null;
  return (
    <div className="chip-row" role="group" aria-label="Team">
      <button type="button" className="chip" aria-pressed={value === ""} onClick={() => onChange("")}>
        All teams
      </button>
      {roster.teams.map((t) => (
        <button key={t.id} type="button" className="chip" aria-pressed={value === t.id} onClick={() => onChange(t.id)}>
          {t.name}
        </button>
      ))}
    </div>
  );
}

/** Players grouped by team, for a native select (works well on phones). */
export function PlayerSelect({
  roster,
  value,
  onChange,
  id,
  filter,
}: {
  roster: DevRoster | undefined;
  value: string;
  onChange: (playerId: string) => void;
  id?: string;
  filter?: (p: DevPlayer) => boolean;
}) {
  const players = (roster?.players ?? []).filter(filter ?? (() => true));
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} required>
      <option value="">{roster && !roster.players.length ? "No rostered players yet: add them under Manage, Teams and rosters" : "Choose a player…"}</option>
      {(roster?.teams ?? []).map((t) => {
        const list = players.filter((p) => p.teamId === t.id);
        if (!list.length) return null;
        return (
          <optgroup key={t.id} label={t.name}>
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {fullName(p)}
                {p.jersey ? ` #${p.jersey}` : ""}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

export const teamName = (roster: DevRoster | undefined, teamId: string | null | undefined) => roster?.teams.find((t) => t.id === teamId)?.name ?? "";
