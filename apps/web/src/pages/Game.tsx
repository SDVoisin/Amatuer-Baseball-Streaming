import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, NavLink, Route, Routes, useParams } from "react-router";
import { type BoxScore, type Clip, type GameDetail, api } from "../api";
import { ClipPlaylist } from "../components/ClipPlaylist";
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
    // While live, keep the score and video list fresh.
    refetchInterval: (query) => (query.state.data?.game.status === "live" ? 5000 : false),
  });
  if (q.error) return <main className="page"><p className="error-text">{(q.error as Error).message}</p></main>;
  if (!q.data) return <main className="page"><p className="muted">Loading game…</p></main>;
  const d = q.data;
  return (
    <main className="page" style={{ maxWidth: 1480 }}>
      <div className="page-head">
        <div>
          <h1>
            {d.awayTeam.name} at {d.homeTeam.name}
          </h1>
          <p className="muted row" style={{ margin: "6px 0 0" }}>
            {d.game.status === "live" && <span className="pill live">Live</span>}
            {formatDateTime(d.game.scheduledAt)}
            {d.field && ` at ${d.field.name}`}
          </p>
        </div>
        <div className="actions condensed" style={{ fontSize: 40, fontWeight: 800 }} aria-label="Score">
          <span className="num">
            {d.game.awayScore}–{d.game.homeScore}
          </span>
        </div>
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
  const ready = game.assets.filter((a) => a.playback);
  const [angle, setAngle] = useState(ready[0]?.angle ?? "cf");
  const q = useQuery({
    queryKey: ["clips", "game-pa", game.game.id],
    queryFn: () => api<{ clips: Clip[] }>(`/api/clips?gameId=${game.game.id}&kind=plate_appearance&limit=500`),
  });
  const clips = [...(q.data?.clips ?? [])].sort((a, b) => a.startMs - b.startMs);
  const full = ready.find((a) => a.angle === angle) ?? ready[0];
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
          src={full?.playback?.url ?? null}
          emptyText="No processed video for this game yet."
          controls={ready.length > 1 && ready.map((a) => (
            <button key={a.id} type="button" aria-pressed={a.angle === full?.angle} onClick={() => setAngle(a.angle)}>
              {ANGLE_NAMES[a.angle] ?? a.angle}
            </button>
          ))}
        />
      )}
    </>
  );
}
