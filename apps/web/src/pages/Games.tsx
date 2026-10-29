import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { type GameListItem, type Team, api } from "../api";
import { Dialog } from "../components/Dialog";
import { formatDateTime, halfArrow } from "../format";
import { useSession } from "../session";

const STATUS_TEXT: Record<string, string> = {
  scheduled: "Scheduled",
  live: "Live now",
  tagging: "Being tagged",
  ready: "Clips ready",
  final: "Final",
  postponed: "Postponed",
  cancelled: "Cancelled",
};

function videoStatus(g: GameListItem) {
  if (g.status === "live") return { cls: "working", text: "Streaming" };
  if (!g.video.length) return { cls: "", text: "No video" };
  if (g.video.some((v) => v.status === "failed")) return { cls: "failed", text: "Video failed" };
  if (g.video.every((v) => v.status === "ready")) return { cls: "ready", text: `${g.video.length} angle${g.video.length > 1 ? "s" : ""}` };
  return { cls: "working", text: "Processing" };
}

export function GamesPage() {
  const { can } = useSession();
  const [adding, setAdding] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ["games"], queryFn: () => api<{ games: GameListItem[] }>("/api/games"), refetchInterval: 15_000 });
  const games = data?.games ?? [];
  const now = Date.now();
  const upcoming = games.filter((g) => Date.parse(g.scheduledAt) >= now).reverse();
  const past = games.filter((g) => Date.parse(g.scheduledAt) < now);

  const table = (list: GameListItem[]) => (
    <div className="table-scroll">
      <table className="stats">
        <thead>
          <tr>
            <th>Date</th>
            <th style={{ textAlign: "left" }}>Matchup</th>
            <th>Score</th>
            <th style={{ textAlign: "left" }}>Status</th>
            <th style={{ textAlign: "left" }}>Video</th>
          </tr>
        </thead>
        <tbody>
          {list.map((g) => {
            const v = videoStatus(g);
            const started = g.status !== "scheduled";
            return (
              <tr key={g.id}>
                <td>{formatDateTime(g.scheduledAt)}</td>
                <td style={{ textAlign: "left" }}>
                  <Link to={`/games/${g.id}`}>
                    {g.awayTeam?.name} at {g.homeTeam?.name}
                  </Link>
                </td>
                <td className="num">{started ? `${g.awayScore}–${g.homeScore}` : "–"}</td>
                <td style={{ textAlign: "left" }}>
                  {g.status === "live" && <span className="pill live" style={{ marginRight: 6 }}>Live</span>}
                  {g.status === "scheduled" && Date.parse(g.scheduledAt) < Date.now() ? "Not tagged yet" : STATUS_TEXT[g.status] ?? g.status}
                  {g.status === "tagging" && (
                    <span className="muted">
                      {" "}
                      ({halfArrow(g.half)} {g.inning})
                    </span>
                  )}
                </td>
                <td style={{ textAlign: "left" }}>
                  <span className={`status ${v.cls}`}>{v.text}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <main className="page">
      <div className="page-head">
        <h1>Games</h1>
        {can.tag && (
          <div className="actions">
            <button className="btn primary" type="button" onClick={() => setAdding(true)}>
              Schedule a game
            </button>
          </div>
        )}
      </div>
      {isLoading && <p className="muted">Loading the schedule…</p>}
      {error && <p className="error-text">{(error as Error).message}</p>}
      {data && !games.length && (
        <div className="empty">
          No games on the schedule yet.
          {can.tag && (
            <div>
              <button className="btn primary" type="button" onClick={() => setAdding(true)}>
                Schedule a game
              </button>
            </div>
          )}
        </div>
      )}
      {upcoming.length > 0 && (
        <section className="section">
          <h2>Upcoming</h2>
          {table(upcoming)}
        </section>
      )}
      {past.length > 0 && (
        <section className="section">
          <h2>Played</h2>
          {table(past)}
        </section>
      )}
      {can.tag && <ScheduleDialog open={adding} onClose={() => setAdding(false)} />}
    </main>
  );
}

function ScheduleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const leagues = useQuery({
    queryKey: ["leagues"],
    queryFn: () => api<{ leagues: { id: string; name: string; seasons: { id: string; name: string }[] }[] }>("/api/leagues"),
    enabled: open,
  });
  const seasons = leagues.data?.leagues.flatMap((l) => l.seasons.map((s) => ({ ...s, league: l.name }))) ?? [];
  const [seasonId, setSeasonId] = useState("");
  const sid = seasonId || seasons.at(-1)?.id || "";
  const season = useQuery({
    queryKey: ["season", sid],
    queryFn: () => api<{ teams: Team[]; fields: { id: string; name: string }[] }>(`/api/seasons/${sid}`),
    enabled: open && Boolean(sid),
  });
  const [form, setForm] = useState({ awayTeamId: "", homeTeamId: "", fieldId: "", when: "", recordingType: "game" });
  const create = useMutation({
    mutationFn: () =>
      api("/api/games", {
        body: {
          seasonId: sid,
          awayTeamId: form.awayTeamId,
          homeTeamId: form.homeTeamId,
          fieldId: form.fieldId || null,
          scheduledAt: new Date(form.when).toISOString(),
          recordingType: form.recordingType,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["games"] });
      toast("Game scheduled");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const teams = season.data?.teams ?? [];
  return (
    <Dialog
      open={open}
      title="Schedule a game"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={!form.awayTeamId || !form.homeTeamId || !form.when || create.isPending}
            onClick={() => create.mutate()}
          >
            Schedule game
          </button>
        </>
      }
    >
      <label className="field">
        <span>Season</span>
        <select value={sid} onChange={(e) => setSeasonId(e.target.value)}>
          {seasons.map((s) => (
            <option key={s.id} value={s.id}>
              {s.league}: {s.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid-2">
        <label className="field">
          <span>Away team</span>
          <select value={form.awayTeamId} onChange={(e) => setForm({ ...form, awayTeamId: e.target.value })}>
            <option value="">Choose…</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Home team</span>
          <select value={form.homeTeamId} onChange={(e) => setForm({ ...form, homeTeamId: e.target.value })}>
            <option value="">Choose…</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Date and time</span>
          <input type="datetime-local" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} />
        </label>
        <label className="field">
          <span>Field</span>
          <select value={form.fieldId} onChange={(e) => setForm({ ...form, fieldId: e.target.value })}>
            <option value="">Not set</option>
            {season.data?.fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Recording type</span>
          <select value={form.recordingType} onChange={(e) => setForm({ ...form, recordingType: e.target.value })}>
            <option value="game">Game</option>
            <option value="scrimmage">Scrimmage</option>
            <option value="practice">Practice</option>
            <option value="bullpen">Bullpen</option>
          </select>
        </label>
      </div>
    </Dialog>
  );
}
