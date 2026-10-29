import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, NavLink, Route, Routes, useNavigate, useParams } from "react-router";
import { type BoxScore, type Clip, type GameDetail, api } from "../api";
import { ClipPlaylist } from "../components/ClipPlaylist";
import { Dialog } from "../components/Dialog";
import { VideoPlayer } from "../components/VideoPlayer";
import { ANGLE_NAMES, formatDateTime, pct } from "../format";
import { useSession } from "../session";
import { ControlRoomTab } from "./ControlRoom";
import { GameVideoTab } from "./GameVideo";
import { LineupsTab } from "./Lineups";
import { TagConsole } from "./TagConsole";

export function GamePage() {
  const { id = "" } = useParams();
  const { can } = useSession();
  const q = useQuery({
    queryKey: ["game", id],
    queryFn: () => api<GameDetail>(`/api/games/${id}`),
    // While live, or while video is uploading or being processed, keep the page fresh.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (d?.game.status === "live") return 5000;
      if (d?.assets.some((a) => a.status === "uploaded" || a.status === "processing" || a.offsetPending)) return 5000;
      return false;
    },
  });
  if (q.error) return <main className="page"><p className="error-text">{(q.error as Error).message}</p></main>;
  if (!q.data) return <main className="page"><p className="muted">Loading game…</p></main>;
  const d = q.data;
  return <GameView d={d} />;
}

function GameView({ d }: { d: GameDetail }) {
  const { can } = useSession();
  const [editing, setEditing] = useState(false);
  const id = d.game.id;
  const off = d.game.status === "postponed" || d.game.status === "cancelled";
  return (
    <main className="page" style={{ maxWidth: 1480 }}>
      <div className="page-head">
        <div>
          <h1>
            {d.awayTeam.name} at {d.homeTeam.name}
          </h1>
          <p className="muted row" style={{ margin: "6px 0 0" }}>
            {d.game.status === "live" && <span className="pill live">Live</span>}
            {off && <span className="pill">{d.game.status === "postponed" ? "Postponed" : "Cancelled"}</span>}
            {formatDateTime(d.game.scheduledAt)}
            {d.field && ` at ${d.field.name}`}
            {can.tag && (
              <button className="btn ghost small" type="button" onClick={() => setEditing(true)}>
                Edit game
              </button>
            )}
          </p>
        </div>
        {!["scheduled", "postponed", "cancelled"].includes(d.game.status) && (
          <div className="actions condensed" style={{ fontSize: 40, fontWeight: 800 }} aria-label="Score">
            <span className="num">
              {d.game.awayScore}–{d.game.homeScore}
            </span>
          </div>
        )}
      </div>
      {d.game.logError && (
        <div className="notice bad">
          The pitch log has a problem: {d.game.logError}. {can.tag && "Fix or remove the entry on the Tag tab."}
        </div>
      )}
      <nav className="tabs" aria-label="Game sections">
        <NavLink end to={`/games/${id}`}>Box score</NavLink>
        <NavLink to={`/games/${id}/watch`}>Watch</NavLink>
        {(can.tag || d.game.status === "live" || d.assets.some((a) => a.source === "live")) && (
          <NavLink to={`/games/${id}/live`}>{can.tag ? "Control room" : "Live stream"}</NavLink>
        )}
        {can.tag && <NavLink to={`/games/${id}/tag`}>Tag pitches</NavLink>}
        {can.tag && <NavLink to={`/games/${id}/lineups`}>Lineups</NavLink>}
        {can.tag && <NavLink to={`/games/${id}/video`}>Video files</NavLink>}
      </nav>
      <Routes>
        <Route index element={<BoxScoreTab game={d} />} />
        <Route path="watch" element={<WatchTab game={d} />} />
        <Route path="live" element={<ControlRoomTab game={d} />} />
        <Route path="tag" element={<TagConsole game={d} />} />
        <Route path="lineups" element={<LineupsTab game={d} />} />
        <Route path="video" element={<GameVideoTab game={d} />} />
      </Routes>
      {can.tag && <EditGameDialog game={d} open={editing} onClose={() => setEditing(false)} />}
    </main>
  );
}

function BoxScoreTab({ game }: { game: GameDetail }) {
  const q = useQuery({ queryKey: ["box", game.game.id], queryFn: () => api<BoxScore>(`/api/games/${game.game.id}/boxscore`) });
  const box = q.data;
  if (!box) return <p className="muted">Loading box score…</p>;
  if (!box.batting.away.length && !box.batting.home.length) {
    return <div className="empty">No pitches logged for this game yet. The box score fills in as the game is tagged.</div>;
  }
  const innings = box.lineScore.away.length;
  const team = (side: "away" | "home") => (side === "away" ? game.awayTeam : game.homeTeam);
  return (
    <>
      <section className="section">
        <div className="table-scroll" style={{ maxWidth: 720 }}>
          <table className="stats">
            <thead>
              <tr>
                <th>Team</th>
                {Array.from({ length: innings }, (_, i) => (
                  <th key={i}>{i + 1}</th>
                ))}
                <th>R</th>
              </tr>
            </thead>
            <tbody>
              {(["away", "home"] as const).map((side) => (
                <tr key={side}>
                  <td>{team(side).shortName}</td>
                  {box.lineScore[side].map((r, i) => {
                    // Leave half-innings that haven't been played blank.
                    const t = box.through;
                    const played = !t || i + 1 < t.inning || (i + 1 === t.inning && (side === "away" || t.half === "bottom"));
                    return <td key={i}>{played ? r : ""}</td>;
                  })}
                  <td>
                    <b>{box.score[side]}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid-2">
        {(["away", "home"] as const).map((side) => (
          <section key={side} className="section">
            <h3 style={{ marginBottom: 8 }}>{team(side).name} batting</h3>
            <div className="table-scroll">
              <table className="stats">
                <thead>
                  <tr>
                    <th>Batter</th>
                    <th>AB</th>
                    <th>R</th>
                    <th>H</th>
                    <th>RBI</th>
                    <th>BB</th>
                    <th>SO</th>
                    <th>P</th>
                  </tr>
                </thead>
                <tbody>
                  {box.batting[side].map((b) => (
                    <tr key={b.playerId}>
                      <td>
                        <Link to={`/players/${b.playerId}`}>{b.name}</Link>
                      </td>
                      <td>{b.line.AB}</td>
                      <td>{b.line.R}</td>
                      <td>{b.line.H}</td>
                      <td>{b.line.RBI}</td>
                      <td>{b.line.BB}</td>
                      <td>{b.line.SO}</td>
                      <td>{b.line.pitchesSeen}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 style={{ margin: "20px 0 8px" }}>{team(side).name} pitching</h3>
            <div className="table-scroll">
              <table className="stats">
                <thead>
                  <tr>
                    <th>Pitcher</th>
                    <th>IP</th>
                    <th>H</th>
                    <th>R</th>
                    <th>ER</th>
                    <th>BB</th>
                    <th>SO</th>
                    <th>Pitches</th>
                    <th>Strike %</th>
                  </tr>
                </thead>
                <tbody>
                  {box.pitching[side].map((p) => (
                    <tr key={p.playerId}>
                      <td>
                        <Link to={`/players/${p.playerId}`}>{p.name}</Link>
                      </td>
                      <td>{p.ip}</td>
                      <td>{p.line.H}</td>
                      <td>{p.line.R}</td>
                      <td>{p.line.ER}</td>
                      <td>{p.line.BB}</td>
                      <td>{p.line.SO}</td>
                      <td>{p.line.pitches}</td>
                      <td>{pct(p.rates["Strike%"], 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

function WatchTab({ game }: { game: GameDetail }) {
  const [mode, setMode] = useState<"atbats" | "full">("atbats");
  const tracks = game.watch ?? [];
  const [angle, setAngle] = useState(tracks[0]?.angle ?? "cf");
  const q = useQuery({
    queryKey: ["clips", "game-pa", game.game.id],
    queryFn: () => api<{ clips: Clip[] }>(`/api/clips?gameId=${game.game.id}&kind=plate_appearance&limit=500`),
  });
  const clips = [...(q.data?.clips ?? [])].sort((a, b) => a.startMs - b.startMs);
  const full = tracks.find((t) => t.angle === angle) ?? tracks[0];
  return (
    <>
      <div className="chip-row" style={{ marginBottom: 16 }} role="group" aria-label="View">
        <button type="button" className="chip" aria-pressed={mode === "atbats"} onClick={() => setMode("atbats")}>
          Every at-bat ({clips.length})
        </button>
        <button type="button" className="chip" aria-pressed={mode === "full"} onClick={() => setMode("full")}>
          Full game
        </button>
      </div>
      {mode === "atbats" ? (
        q.isLoading ? (
          <p className="muted">Loading at-bats…</p>
        ) : (
          <ClipPlaylist clips={clips} emptyText="No at-bats have been logged for this game yet." />
        )
      ) : (
        <VideoPlayer
          src={full?.url ?? null}
          emptyText="No processed video for this game yet."
          controls={tracks.length > 1 && tracks.map((t) => (
            <button key={t.angle} type="button" aria-pressed={t.angle === full?.angle} onClick={() => setAngle(t.angle)}>
              {ANGLE_NAMES[t.angle] ?? t.angle}
            </button>
          ))}
        />
      )}
    </>
  );
}

/** Reschedule, move, postpone or cancel a game; admins can delete one entered by mistake. */
function EditGameDialog({ game, open, onClose }: { game: GameDetail; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { can, toast } = useSession();
  const season = useQuery({
    queryKey: ["season", game.game.seasonId],
    queryFn: () => api<{ fields: { id: string; name: string }[] }>(`/api/seasons/${game.game.seasonId}`),
    enabled: open,
  });
  const local = (iso: string) => {
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  const [form, setForm] = useState({ when: "", fieldId: "", status: "scheduled" });
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (open) {
      setForm({ when: local(game.game.scheduledAt), fieldId: game.game.fieldId ?? "", status: game.game.status });
      setConfirmDelete(false);
    }
  }, [open, game]);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/games/${game.game.id}`, {
        method: "PATCH",
        body: { scheduledAt: new Date(form.when).toISOString(), fieldId: form.fieldId || null, ...(form.status !== game.game.status && { status: form.status }) },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["game", game.game.id] });
      void qc.invalidateQueries({ queryKey: ["games"] });
      toast("Game saved");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/games/${game.game.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["games"] });
      toast("Game deleted");
      nav("/games");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  // Only an unplayed game can be postponed or cancelled.
  const canChangeStatus = ["scheduled", "postponed", "cancelled"].includes(game.game.status);
  return (
    <Dialog
      open={open}
      title="Edit game"
      onClose={onClose}
      footer={
        <>
          {can.admin && (
            <button
              className="btn danger"
              type="button"
              style={{ marginRight: "auto" }}
              disabled={remove.isPending}
              onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
            >
              {confirmDelete ? "Yes, delete this game" : "Delete game"}
            </button>
          )}
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!form.when || save.isPending} onClick={() => save.mutate()}>
            Save game
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Date and time</span>
          <input type="datetime-local" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })} />
        </label>
        <label className="field">
          <span>Field</span>
          <select value={form.fieldId} onChange={(e) => setForm({ ...form, fieldId: e.target.value })}>
            <option value="">No field set</option>
            {(season.data?.fields ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {canChangeStatus && (
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
            <legend style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 6 }}>Status</legend>
            {[
              ["scheduled", "On the schedule"],
              ["postponed", "Postponed (new date to come)"],
              ["cancelled", "Cancelled"],
            ].map(([v, label]) => (
              <label key={v} className="row" style={{ gap: 8 }}>
                <input type="radio" name="status" checked={form.status === v} onChange={() => setForm({ ...form, status: v! })} />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {confirmDelete && (
          <p className="error-text" style={{ margin: 0, fontSize: 13 }}>
            Deleting removes the game from the schedule. Games with pitches or video can't be deleted; mark them cancelled instead.
          </p>
        )}
      </div>
    </Dialog>
  );
}
