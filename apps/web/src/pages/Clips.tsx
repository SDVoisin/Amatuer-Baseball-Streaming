/**
 * Video search: combine filters, then watch every match back to back.
 * Filters live in the URL, so a search can be bookmarked or sent to someone.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { BATTED_BALL_TYPES, PA_OUTCOMES, PITCH_RESULTS, PITCH_TYPES } from "@diamond/shared";
import { type Clip, type PlayerT, api } from "../api";
import { ClipPlaylist } from "../components/ClipPlaylist";
import { label } from "../format";
import { useSession } from "../session";

const PRESETS: { text: string; params: Record<string, string> }[] = [
  { text: "Two-strike at-bats", params: { kind: "plate_appearance", strikes: "2" } },
  { text: "With runners in scoring position", params: { kind: "plate_appearance", runnersOn: "risp" } },
  { text: "First pitches", params: { kind: "pitch", balls: "0", strikes: "0" } },
  { text: "Swing and miss", params: { kind: "pitch", pitchResult: "swinging_strike" } },
  { text: "Hard stuff (80+ mph)", params: { kind: "pitch", minVelo: "80" } },
];

export function ClipsPage() {
  const [params, setParams] = useSearchParams();
  const { can, me, toast } = useSession();
  const nav = useNavigate();
  const players = useQuery({ queryKey: ["players"], queryFn: () => api<{ players: PlayerT[] }>("/api/players") });
  const query = params.toString();
  const results = useQuery({
    queryKey: ["clips", query],
    queryFn: () => api<{ total: number; clips: Clip[] }>(`/api/clips?${query}${params.has("limit") ? "" : "&limit=200"}`),
  });

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const sel = (k: string, labelText: string, options: readonly string[], fmt: (o: string) => string = label) => (
    <label className="field">
      <span>{labelText}</span>
      <select value={params.get(k) ?? ""} onChange={(e) => set(k, e.target.value)}>
        <option value="">Any</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {fmt(o)}
          </option>
        ))}
      </select>
    </label>
  );
  const playerSelect = (k: string, labelText: string) => (
    <label className="field">
      <span>{labelText}</span>
      <select value={params.get(k) ?? ""} onChange={(e) => set(k, e.target.value)}>
        <option value="">Anyone</option>
        {players.data?.players.map((p) => (
          <option key={p.id} value={p.id}>
            {p.lastName}, {p.firstName}
          </option>
        ))}
      </select>
    </label>
  );

  const save = useMutation({
    mutationFn: async () => {
      const title = window.prompt("Name this playlist", "Video search");
      if (!title) return null;
      return api<{ playlist: { id: string } }>("/api/playlists", {
        body: {
          title,
          clipIds: results.data!.clips.map((c) => c.id),
          search: Object.fromEntries(params),
          visibility: can.coach ? "team" : "private",
        },
      });
    },
    onSuccess: (r) => {
      if (r) {
        toast("Playlist saved");
        nav(`/playlists/${r.playlist.id}`);
      }
    },
    onError: (e) => toast((e as Error).message, true),
  });

  const total = results.data?.total ?? 0;
  const shown = results.data?.clips.length ?? 0;
  const canSave = me?.user.role !== "recruiter" && shown > 0;

  return (
    <main className="page" style={{ maxWidth: 1480 }}>
      <div className="page-head">
        <h1>Video search</h1>
        <div className="actions">
          {params.toString() && (
            <button className="btn" type="button" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
              Clear filters
            </button>
          )}
          {canSave && (
            <button className="btn primary" type="button" onClick={() => save.mutate()} disabled={save.isPending}>
              Save as playlist
            </button>
          )}
        </div>
      </div>
      <div className="chip-row" style={{ marginBottom: 20 }} role="group" aria-label="Common searches">
        {PRESETS.map((p) => {
          const active = Object.entries(p.params).every(([k, v]) => params.get(k) === v);
          return (
            <button
              key={p.text}
              type="button"
              className="chip"
              aria-pressed={active}
              onClick={() => {
                const next = new URLSearchParams(params);
                for (const [k, v] of Object.entries(p.params)) next.set(k, v);
                setParams(next, { replace: true });
              }}
            >
              {p.text}
            </button>
          );
        })}
      </div>
      <div className="split-filters">
        <aside className="stack panel" aria-label="Filters">
          <label className="field">
            <span>Show</span>
            <select value={params.get("kind") ?? ""} onChange={(e) => set("kind", e.target.value)}>
              <option value="">At-bats (or pitches, if filtering by pitch)</option>
              <option value="plate_appearance">Whole at-bats</option>
              <option value="pitch">Single pitches</option>
              <option value="defense">Defensive plays</option>
              <option value="baserunning">Baserunning</option>
            </select>
          </label>
          {playerSelect("batterId", "Batter")}
          {playerSelect("pitcherId", "Pitcher")}
          {playerSelect("playerId", "Anyone involved")}
          <div className="grid-2" style={{ gap: 8 }}>
            {sel("balls", "Balls", ["0", "1", "2", "3"], (o) => o)}
            {sel("strikes", "Strikes", ["0", "1", "2"], (o) => o)}
            {sel("outs", "Outs", ["0", "1", "2"], (o) => o)}
            {sel("inning", "Inning", ["1", "2", "3", "4", "5", "6", "7", "8", "9"], (o) => o)}
          </div>
          {sel("runnersOn", "Runners", ["empty", "on", "risp", "loaded"], (o) => ({ empty: "Bases empty", on: "Anyone on", risp: "In scoring position", loaded: "Loaded" })[o] ?? o)}
          {sel("pitchType", "Pitch type", PITCH_TYPES)}
          {sel("pitchResult", "Pitch result", PITCH_RESULTS)}
          {sel("outcome", "At-bat result", PA_OUTCOMES)}
          {sel("battedBallType", "Batted ball", BATTED_BALL_TYPES)}
          <div className="grid-2" style={{ gap: 8 }}>
            {sel("batterHand", "Batter hits", ["L", "R"], (o) => (o === "L" ? "Left" : "Right"))}
            {sel("pitcherHand", "Pitcher throws", ["L", "R"], (o) => (o === "L" ? "Left" : "Right"))}
            <label className="field">
              <span>Min mph</span>
              <input inputMode="numeric" value={params.get("minVelo") ?? ""} onChange={(e) => set("minVelo", e.target.value.replace(/\D/g, ""))} />
            </label>
            <label className="field">
              <span>Max mph</span>
              <input inputMode="numeric" value={params.get("maxVelo") ?? ""} onChange={(e) => set("maxVelo", e.target.value.replace(/\D/g, ""))} />
            </label>
          </div>
        </aside>
        <section aria-live="polite">
          {results.isLoading ? (
            <p className="muted">Searching…</p>
          ) : results.error ? (
            <p className="error-text">{(results.error as Error).message}</p>
          ) : (
            <ClipPlaylist
              clips={results.data?.clips ?? []}
              emptyText="No clips match these filters. Try removing one."
              listHeader={
                <p className="muted" style={{ margin: 0 }}>
                  {total === shown ? `${total} clips` : `Showing ${shown} of ${total} clips`}
                </p>
              }
            />
          )}
        </section>
      </div>
    </main>
  );
}
