import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router";
import { PlayerTesting, PlayerTrackman } from "./PlayerDev";
import { PlayerUploads } from "./PlayerUploads";
import { EditPlayerDialog } from "../components/EditPlayerDialog";
import { PastStatLines } from "./dev/PastStats";
import { DisciplineTab } from "./PlayerDiscipline";
import { PlayerWorkouts } from "./PlayerWorkouts";
import { PlayerBiomech } from "./dev/Biomech";
import { type Clip, type PlaylistT, type Profile, api, qs } from "../api";
import { ClipPlaylist } from "../components/ClipPlaylist";
import { Dialog } from "../components/Dialog";
import { SprayField, StrikeZone } from "../components/Zone";
import { OUTCOME_SHORT, avg, fixed, formatDate, height, label, pct } from "../format";
import { useSession } from "../session";

export function PlayerPage() {
  const { id = "" } = useParams();
  const { can, me } = useSession();
  // Workouts: staff, and the player themselves or their parent.
  const canWorkouts = can.coach || Boolean(me?.playerIds.includes(id));
  // Staff edit anyone; a player their own profile, a parent their child's.
  const canEdit = can.coach || Boolean(me?.playerIds.includes(id));
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ["profile", id], queryFn: () => api<Profile>(`/api/players/${id}/profile`) });
  if (q.error) return <main className="page"><p className="error-text">{(q.error as Error).message}</p></main>;
  if (!q.data) return <main className="page"><p className="muted">Loading profile…</p></main>;
  const d = q.data;
  const p = d.player;
  const team = d.teams[0];
  const isPitcher = Boolean(d.pitching);
  return (
    <main className="page">
      <div className="profile-head">
        <div className="jersey" aria-label={team?.jersey ? `Number ${team.jersey}` : undefined}>
          {team?.jersey ?? p.primaryPosition ?? "–"}
        </div>
        <div>
          <h1>
            {p.firstName} {p.lastName}
          </h1>
          <div className="facts">
            {team && (
              <span>
                <b>{team.name}</b> {team.season}
              </span>
            )}
            {p.primaryPosition && (
              <span>
                <b>{p.positions?.length ? p.positions.join(", ") : p.primaryPosition}</b>
              </span>
            )}
            <span>
              Bats/throws <b>{p.bats ?? "?"}/{p.throws ?? "?"}</b>
            </span>
            {p.gradYear && (
              <span>
                Class of <b>{p.gradYear}</b>
              </span>
            )}
            {p.heightIn && <b>{height(p.heightIn)}</b>}
            {p.weightLb && <b>{p.weightLb} lb</b>}
            {p.school && <span>{p.school}</span>}
            {p.alumniYear != null && (
              <span className="alumni-badge">
                GLC alumni {p.alumniYear}
                {p.nowAt && <b> · {p.nowAt}</b>}
              </span>
            )}
          </div>
        </div>
        {canEdit && (
          <button className="btn small profile-edit" type="button" onClick={() => setEditing(true)}>
            Edit profile
          </button>
        )}
      </div>
      {editing && <EditPlayerDialog d={d} onClose={() => setEditing(false)} />}
      <nav className="tabs" aria-label="Profile sections">
        <NavLink end to={`/players/${id}`}>Overview</NavLink>
        {canWorkouts && <NavLink to={`/players/${id}/workouts`}>Workouts</NavLink>}
        {can.coach && <NavLink to={`/players/${id}/testing`}>Testing & strength</NavLink>}
        {can.coach && <NavLink to={`/players/${id}/biomech`}>Biomechanics</NavLink>}
        {can.coach && <NavLink to={`/players/${id}/trackman`}>TrackMan</NavLink>}
        <NavLink to={`/players/${id}/video`}>Video</NavLink>
        <NavLink to={`/players/${id}/games`}>Game log</NavLink>
        <NavLink to={`/players/${id}/discipline`}>Plate discipline</NavLink>
        <NavLink to={`/players/${id}/charts`}>Game charts</NavLink>
        <NavLink to={`/players/${id}/reels`}>Reels</NavLink>
      </nav>
      <Routes>
        <Route index element={<Overview d={d} />} />
        {canWorkouts && <Route path="workouts" element={<PlayerWorkouts playerId={id} />} />}
        {can.coach && <Route path="testing" element={<PlayerTesting playerId={id} />} />}
        {can.coach && <Route path="biomech" element={<PlayerBiomech playerId={id} />} />}
        {can.coach && <Route path="trackman" element={<PlayerTrackman playerId={id} />} />}
        <Route path="development" element={<Navigate to={`/players/${id}/testing`} replace />} />
        <Route path="video" element={<VideoTab playerId={id} playerName={`${d.player.firstName} ${d.player.lastName}`} isPitcher={isPitcher} hasBatting={Boolean(d.batting)} />} />
        <Route path="games" element={<GameLog d={d} />} />
        <Route path="discipline" element={<DisciplineTab playerId={id} />} />
        <Route path="charts" element={<Charts playerId={id} />} />
        <Route path="reels" element={<Reels playerId={id} d={d} />} />
      </Routes>
    </main>
  );
}

function Overview({ d }: { d: Profile }) {
  const { me, can, toast } = useSession();
  const qc = useQueryClient();
  const isGuardian = me?.user.role === "parent" && me.playerIds.includes(d.player.id);
  const share = useMutation({
    mutationFn: (v: boolean) => api(`/api/players/${d.player.id}`, { method: "PATCH", body: { externalShareApproved: v } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile", d.player.id] });
      toast("Sharing setting saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const consent = useMutation({
    mutationFn: (v: string) => api(`/api/players/${d.player.id}`, { method: "PATCH", body: { consentStatus: v } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile", d.player.id] });
      toast("Consent saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const workload = useQuery({
    queryKey: ["workload", d.player.id],
    queryFn: () =>
      api<{ outings: { gameId: string; date: string; pitches: number }[]; dailyMax: number | null; availableOn: string | null }>(`/api/players/${d.player.id}/workload`),
    enabled: Boolean(d.pitching),
  });
  const b = d.batting;
  const pt = d.pitching;
  return (
    <>
      {!b && !pt && (
        <div className="empty" style={{ marginBottom: "var(--s5)" }}>
          No game stats in this system yet. They appear once this player's games are tagged.
          {can.coach && " Past GameChanger stats show further down when a sheet includes this player."}
          {can.coach && (
            <div className="row" style={{ justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
              <Link className="btn" to={`/players/${d.player.id}/testing`}>
                Testing and strength
              </Link>
              <Link className="btn" to={`/players/${d.player.id}/trackman`}>
                TrackMan
              </Link>
            </div>
          )}
        </div>
      )}
      {b && (
        <section className="section">
          <h2>Hitting</h2>
          <div className="statline" style={{ marginTop: 12 }}>
            {[
              ["AVG", avg(b.rates.AVG)],
              ["OBP", avg(b.rates.OBP)],
              ["SLG", avg(b.rates.SLG)],
              ["OPS", avg(b.rates.OPS)],
              ["PA", b.line.PA],
              ["H", b.line.H],
              ["HR", b.line.HR],
              ["RBI", b.line.RBI],
              ["BB", b.line.BB],
              ["K%", pct(b.rates["K%"], 0)],
              ["SB", b.line.SB],
            ].map(([k, v]) => (
              <div key={k}>
                <b>{v}</b>
                <span>{k}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {pt && (
        <section className="section">
          <h2>Pitching</h2>
          <div className="statline" style={{ marginTop: 12 }}>
            {[
              ["IP", pt.ip],
              ["ERA", fixed(pt.rates.ERA)],
              ["WHIP", fixed(pt.rates.WHIP)],
              ["K", pt.line.SO],
              ["BB", pt.line.BB],
              ["K%", pct(pt.rates["K%"], 0)],
              ["Strike %", pct(pt.rates["Strike%"], 0)],
              ["1st-pitch strike", pct(pt.rates["FPS%"], 0)],
              ["Whiff %", pct(pt.rates["Whiff%"], 0)],
            ].map(([k, v]) => (
              <div key={k}>
                <b>{v}</b>
                <span>{k}</span>
              </div>
            ))}
          </div>
          {d.pitchMix.length > 0 && (
            <div className="table-scroll" style={{ marginTop: 16, maxWidth: 640 }}>
              <table className="stats">
                <thead>
                  <tr>
                    <th>Pitch</th>
                    <th>Thrown</th>
                    <th>Usage</th>
                    <th>Avg mph</th>
                    <th>Top mph</th>
                    <th>Strike %</th>
                  </tr>
                </thead>
                <tbody>
                  {d.pitchMix.map((m) => {
                    const total = d.pitchMix.reduce((a, x) => a + x.n, 0);
                    return (
                      <tr key={m.pitchType ?? "none"}>
                        <td>{m.pitchType ? label(m.pitchType) : "Not recorded"}</td>
                        <td>{m.n}</td>
                        <td>{pct(m.n / total, 0)}</td>
                        <td>{m.avgVelo ? Number(m.avgVelo).toFixed(1) : "–"}</td>
                        <td>{m.maxVelo ? Number(m.maxVelo).toFixed(1) : "–"}</td>
                        <td>{pct(Number(m.strikePct), 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {workload.data && workload.data.outings.length > 0 && (
            <p style={{ marginTop: 12 }}>
              Last outing: <b>{workload.data.outings[0]!.pitches} pitches</b> on {formatDate(workload.data.outings[0]!.date)}.
              {workload.data.availableOn && (
                <>
                  {" "}
                  Rest rules say next available <b>{formatDate(workload.data.availableOn, { weekday: "short", month: "short", day: "numeric" })}</b>.
                </>
              )}
              {workload.data.dailyMax && <span className="muted"> League daily limit: {workload.data.dailyMax}.</span>}
            </p>
          )}
        </section>
      )}
      {can.coach && <PastStatLines playerId={d.player.id} />}
      {(isGuardian || can.admin) && (
        <section className="section panel stack" style={{ maxWidth: 640 }}>
          <h3>Consent</h3>
          <label className="field">
            <span>Filming and storing game video of {d.player.firstName}</span>
            <select value={d.player.consentStatus} onChange={(e) => consent.mutate(e.target.value)}>
              <option value="granted">Allowed</option>
              <option value="revoked">Not allowed</option>
              <option value="pending">Not decided yet</option>
            </select>
          </label>
          {d.player.consentStatus !== "granted" && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Without consent, coaches are reminded not to feature {d.player.firstName} in shared video, and reels can't be sent outside the league.
            </p>
          )}
          <h3 style={{ marginTop: 8 }}>Sharing with recruiters</h3>
          <p className="muted" style={{ margin: "6px 0 12px" }}>
            {d.player.externalShareApproved
              ? "Coaches and the player can send private, expiring links to reels. You can see every link and every view."
              : "Reels can't be shared outside the league until a parent or guardian allows it."}
          </p>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={d.player.externalShareApproved} onChange={(e) => share.mutate(e.target.checked)} />
            Allow sharing reels outside the league
          </label>
        </section>
      )}
    </>
  );
}

function VideoTab({ playerId, playerName, isPitcher, hasBatting }: { playerId: string; playerName: string; isPitcher: boolean; hasBatting: boolean }) {
  // ?show=uploads opens straight onto uploaded video.
  const [search] = useSearchParams();
  const [mode, setMode] = useState<"batting" | "pitching" | "defense" | "development">(
    // No game stats (alumni, new players): their uploaded video is all there is.
    search.get("show") === "uploads" || (!hasBatting && !isPitcher) ? "development" : hasBatting ? "batting" : "pitching",
  );
  const params: Record<string, string> =
    mode === "batting"
      ? { batterId: playerId, kind: "plate_appearance" }
      : mode === "pitching"
        ? { pitcherId: playerId, kind: "plate_appearance" }
        : { playerId, kind: "defense" };
  const q = useQuery({
    queryKey: ["clips", "player", playerId, mode],
    queryFn: () => api<{ clips: Clip[]; total: number }>(`/api/clips${qs({ ...params, limit: 500 })}`),
    enabled: mode !== "development",
  });
  return (
    <>
      <div className="chip-row" style={{ marginBottom: 16 }} role="group" aria-label="Which clips">
        <button type="button" className="chip" aria-pressed={mode === "batting"} onClick={() => setMode("batting")}>
          At the plate
        </button>
        {isPitcher && (
          <button type="button" className="chip" aria-pressed={mode === "pitching"} onClick={() => setMode("pitching")}>
            On the mound
          </button>
        )}
        <button type="button" className="chip" aria-pressed={mode === "defense"} onClick={() => setMode("defense")}>
          In the field
        </button>
        <button type="button" className="chip" aria-pressed={mode === "development"} onClick={() => setMode("development")}>
          Uploaded
        </button>
        {mode !== "development" && (
          <Link className="btn small" to={`/clips?${new URLSearchParams(params)}`} style={{ marginLeft: "auto" }}>
            Filter in video search
          </Link>
        )}
      </div>
      {mode === "development" ? (
        <PlayerUploads playerId={playerId} playerName={playerName} />
      ) : q.isLoading ? (
        <p className="muted">Loading clips…</p>
      ) : (
        <ClipPlaylist clips={q.data?.clips ?? []} emptyText="No clips yet." />
      )}
    </>
  );
}

function GameLog({ d }: { d: Profile }) {
  return (
    <>
      {d.battingLog.length > 0 && (
        <section className="section">
          <h2>Hitting by game</h2>
          <div className="table-scroll" style={{ marginTop: 12 }}>
            <table className="stats">
              <thead>
                <tr>
                  <th>Date</th>
                  <th style={{ textAlign: "left" }}>Opponent</th>
                  <th>PA</th>
                  <th>AB</th>
                  <th>H</th>
                  <th>2B</th>
                  <th>3B</th>
                  <th>HR</th>
                  <th>R</th>
                  <th>RBI</th>
                  <th>BB</th>
                  <th>SO</th>
                  <th>SB</th>
                </tr>
              </thead>
              <tbody>
                {d.battingLog.map((g) => (
                  <tr key={g.gameId}>
                    <td>
                      <Link to={`/games/${g.gameId}`}>{formatDate(g.date)}</Link>
                    </td>
                    <td style={{ textAlign: "left" }}>{g.opponent}</td>
                    <td>{g.line.PA}</td>
                    <td>{g.line.AB}</td>
                    <td>{g.line.H}</td>
                    <td>{g.line["2B"]}</td>
                    <td>{g.line["3B"]}</td>
                    <td>{g.line.HR}</td>
                    <td>{g.line.R}</td>
                    <td>{g.line.RBI}</td>
                    <td>{g.line.BB}</td>
                    <td>{g.line.SO}</td>
                    <td>{g.line.SB}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {d.pitchingLog.length > 0 && (
        <section className="section">
          <h2>Pitching by game</h2>
          <div className="table-scroll" style={{ marginTop: 12 }}>
            <table className="stats">
              <thead>
                <tr>
                  <th>Date</th>
                  <th style={{ textAlign: "left" }}>Opponent</th>
                  <th>IP</th>
                  <th>BF</th>
                  <th>H</th>
                  <th>R</th>
                  <th>ER</th>
                  <th>BB</th>
                  <th>SO</th>
                  <th>Pitches</th>
                  <th>Strikes</th>
                </tr>
              </thead>
              <tbody>
                {d.pitchingLog.map((g) => (
                  <tr key={g.gameId}>
                    <td>
                      <Link to={`/games/${g.gameId}`}>{formatDate(g.date)}</Link>
                    </td>
                    <td style={{ textAlign: "left" }}>{g.opponent}</td>
                    <td>{g.ip}</td>
                    <td>{g.line.BF}</td>
                    <td>{g.line.H}</td>
                    <td>{g.line.R}</td>
                    <td>{g.line.ER}</td>
                    <td>{g.line.BB}</td>
                    <td>{g.line.SO}</td>
                    <td>{g.line.pitches}</td>
                    <td>{g.line.strikes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {!d.battingLog.length && !d.pitchingLog.length && <div className="empty">No games logged yet.</div>}
    </>
  );
}

const HIT_COLOR: Record<string, string> = { single: "#3dbe6c", double: "#1f7a46", triple: "#f2b33d", home_run: "#e2483d" };

function Charts({ playerId }: { playerId: string }) {
  const q = useQuery({
    queryKey: ["charts", playerId],
    queryFn: () =>
      api<{
        spray: { angle: number; distanceFt: number; outcome: string | null; battedBallType: string | null }[];
        zoneAsBatter: { x: number; y: number; result: string }[];
        pitchesAsPitcher: { x: number | null; y: number | null; result: string; pitchType: string | null }[];
      }>(`/api/players/${playerId}/charts`),
  });
  if (!q.data) return <p className="muted">Loading charts…</p>;
  const { spray, zoneAsBatter, pitchesAsPitcher } = q.data;
  const pitched = pitchesAsPitcher.filter((p) => p.x !== null && p.y !== null);
  const swingColor = (r: string) => (r === "swinging_strike" ? "#e2483d" : r === "in_play" ? "#1f6feb" : r === "ball" ? "#3dbe6c" : "#c9861c");
  return (
    <div className="grid-2">
      <section className="section">
        <h2>Spray chart</h2>
        <p className="muted" style={{ margin: "4px 0 12px" }}>
          {spray.length} balls in play. Hits are coloured; outs are grey.
        </p>
        <SprayField
          dots={spray.map((s) => ({
            angle: s.angle,
            ft: s.distanceFt,
            color: (s.outcome && HIT_COLOR[s.outcome]) || "#9aa3b0",
            title: `${label(s.outcome) || "Out"}${s.battedBallType ? `, ${label(s.battedBallType)}` : ""}`,
          }))}
        />
        <div className="legend" style={{ marginTop: 8 }}>
          {Object.entries(HIT_COLOR).map(([k, c]) => (
            <span key={k}>
              <i style={{ background: c }} />
              {OUTCOME_SHORT[k]}
            </span>
          ))}
          <span>
            <i style={{ background: "#9aa3b0" }} />
            Out
          </span>
        </div>
      </section>
      {zoneAsBatter.length > 0 && (
        <section className="section">
          <h2>Pitches seen</h2>
          <p className="muted" style={{ margin: "4px 0 12px" }}>
            Where pitches crossed the plate, from the catcher's view.
          </p>
          <StrikeZone value={null} size={1.3} dots={zoneAsBatter.map((z) => ({ x: z.x, y: z.y, color: swingColor(z.result) }))} />
          <div className="legend" style={{ marginTop: 8 }}>
            <span><i style={{ background: "#e2483d" }} />Swing and miss</span>
            <span><i style={{ background: "#1f6feb" }} />In play</span>
            <span><i style={{ background: "#c9861c" }} />Called strike or foul</span>
            <span><i style={{ background: "#3dbe6c" }} />Ball</span>
          </div>
        </section>
      )}
      {pitched.length > 0 && (
        <section className="section">
          <h2>Pitch locations</h2>
          <p className="muted" style={{ margin: "4px 0 12px" }}>
            {pitched.length} pitches with a location logged, from the catcher's view.
          </p>
          <StrikeZone value={null} size={1.3} dots={pitched.map((z) => ({ x: z.x!, y: z.y!, color: swingColor(z.result) }))} />
        </section>
      )}
    </div>
  );
}

const REEL_TEMPLATES: { key: string; text: string; queries: Record<string, string>[] }[] = [
  { key: "hits", text: "Every hit", queries: ["single", "double", "triple", "home_run"].map((o) => ({ kind: "plate_appearance", outcome: o })) },
  { key: "atbats", text: "Every at-bat", queries: [{ kind: "plate_appearance" }] },
  { key: "ks", text: "Every strikeout pitched", queries: ["strikeout_swinging", "strikeout_looking"].map((o) => ({ kind: "plate_appearance", outcome: o })) },
];

function Reels({ playerId, d }: { playerId: string; d: Profile }) {
  const { me, toast } = useSession();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["playlists", "player", playerId], queryFn: () => api<{ playlists: PlaylistT[] }>(`/api/playlists?playerId=${playerId}`) });
  const canCreate = me && me.user.role !== "recruiter" && (me.user.role === "admin" || me.user.role === "coach" || me.user.role === "operator" || me.playerIds.includes(playerId));
  const create = useMutation({
    mutationFn: async (tpl: (typeof REEL_TEMPLATES)[number]) => {
      const roleKey = tpl.key === "ks" ? "pitcherId" : "batterId";
      const lists = await Promise.all(tpl.queries.map((qq) => api<{ clips: Clip[] }>(`/api/clips${qs({ ...qq, [roleKey]: playerId, limit: 200 })}`)));
      const clips = lists.flatMap((l) => l.clips).sort((a, b) => a.gameDate.localeCompare(b.gameDate) || a.startMs - b.startMs);
      if (!clips.length) throw new Error("No clips for that reel yet");
      return api<{ playlist: { id: string } }>("/api/playlists", {
        body: { title: `${d.player.firstName} ${d.player.lastName}: ${tpl.text.toLowerCase()}`, kind: "reel", playerId, visibility: "team", clipIds: clips.map((c) => c.id) },
      });
    },
    onSuccess: (r) => nav(`/playlists/${r.playlist.id}`),
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <>
      {canCreate && (
        <div className="panel" style={{ marginBottom: 20 }}>
          <h3>Start a recruiting reel</h3>
          <p className="muted" style={{ margin: "6px 0 12px" }}>
            Pick a starting point; you can reorder and trim the list, then render it as one video with a title card.
          </p>
          <div className="row">
            {REEL_TEMPLATES.filter((t) => t.key !== "ks" || d.pitching).map((t) => (
              <button key={t.key} className="btn" type="button" disabled={create.isPending} onClick={() => create.mutate(t)}>
                {t.text}
              </button>
            ))}
          </div>
        </div>
      )}
      {q.data && !q.data.playlists.length && <div className="empty">No reels yet.</div>}
      {q.data && q.data.playlists.length > 0 && (
        <ul className="cliplist">
          {q.data.playlists.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => nav(`/playlists/${p.id}`)}>
                <span className="t">{p.title}</span>
                <span className="r">{p.itemCount} clips</span>
                <span className="m">
                  {p.kind === "reel" ? "Recruiting reel" : "Playlist"} by {p.owner}, {formatDate(p.createdAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
