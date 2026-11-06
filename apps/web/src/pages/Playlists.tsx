import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type PlaylistDetail, type PlaylistT, api } from "../api";
import { ClipPlaylist } from "../components/ClipPlaylist";
import { Dialog } from "../components/Dialog";
import { ANGLE_NAMES, clock, formatDate, formatDateTime } from "../format";
import { useSession } from "../session";

export function PlaylistsPage() {
  const q = useQuery({ queryKey: ["playlists"], queryFn: () => api<{ playlists: PlaylistT[] }>("/api/playlists") });
  const nav = useNavigate();
  const list = q.data?.playlists ?? [];
  return (
    <main className="page">
      <div className="page-head">
        <h1>Playlists and reels</h1>
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.data && !list.length && (
        <div className="empty">
          Nothing saved yet. Run a video search and save the results, or start a recruiting reel from a player's profile.
          <div>
            <Link className="btn primary" to="/clips">
              Open video search
            </Link>
          </div>
        </div>
      )}
      {list.length > 0 && (
        <ul className="cliplist" style={{ maxHeight: "none" }}>
          {list.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => nav(`/playlists/${p.id}`)}>
                <span className="t">{p.title}</span>
                <span className="r">{p.itemCount} clips</span>
                <span className="m">
                  {p.kind === "reel" ? "Recruiting reel" : "Playlist"} by {p.owner}, {formatDate(p.createdAt)}
                  {p.visibility === "private" ? ", only you" : p.visibility === "team" ? ", shared with staff" : ", league"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function PlaylistPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const { toast } = useSession();
  const nav = useNavigate();
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [angle, setAngle] = useState("cf");
  const [layout, setLayout] = useState<"standard" | "pitch_chart">("standard");
  const q = useQuery({
    queryKey: ["playlist", id],
    queryFn: () => api<PlaylistDetail>(`/api/playlists/${id}`),
    // Keep checking while a render is in progress.
    refetchInterval: (query) => (query.state.data?.renders.some((r) => r.status === "queued" || r.status === "running") ? 3000 : false),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["playlist", id] });
  const render = useMutation({
    mutationFn: () => api(`/api/playlists/${id}/render`, { body: { angle, layout } }),
    onSuccess: () => {
      refresh();
      toast("Rendering started");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const removeItem = useMutation({
    mutationFn: (itemId: string) => api(`/api/playlists/${id}/items/${itemId}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
  const reorder = useMutation({
    mutationFn: (itemIds: string[]) => api(`/api/playlists/${id}/order`, { method: "PUT", body: { itemIds } }),
    onSuccess: refresh,
  });
  const del = useMutation({
    mutationFn: () => api(`/api/playlists/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["playlists"] });
      nav("/playlists");
    },
  });
  const revoke = useMutation({
    mutationFn: (token: string) => api(`/api/share-links/${token}`, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast("Link turned off");
    },
  });

  if (q.error) return <main className="page"><p className="error-text">{(q.error as Error).message}</p></main>;
  if (!q.data) return <main className="page"><p className="muted">Loading…</p></main>;
  const { playlist, items, renders, shares, canEdit } = q.data;
  const move = (i: number, dir: -1 | 1) => {
    const ids = items.map((x) => x.itemId);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  };
  const totalSec = items.reduce((a, x) => a + (x.clip.endMs - x.clip.startMs) / 1000, 0);
  const latest = renders[0];

  return (
    <main className="page" style={{ maxWidth: 1480 }}>
      <div className="page-head">
        <div>
          <h1>{playlist.title}</h1>
          <p className="muted" style={{ margin: "6px 0 0" }}>
            {playlist.kind === "reel" ? "Recruiting reel" : "Playlist"}, {items.length} clips, {clock(totalSec * 1000)} total
            {playlist.playerId && (
              <>
                {" · "}
                <Link to={`/players/${playlist.playerId}`}>Player profile</Link>
              </>
            )}
          </p>
        </div>
        {canEdit && (
          <div className="actions">
            <button className="btn" type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>
              {editing ? "Done editing" : "Edit list"}
            </button>
            <button className="btn" type="button" onClick={() => setSharing(true)}>
              Share outside the league
            </button>
          </div>
        )}
      </div>

      {editing ? (
        <div className="stack">
          <ol className="cliplist" style={{ maxHeight: "none", listStyle: "none" }}>
            {items.map((it, i) => (
              <li key={it.itemId} className="row" style={{ padding: "8px 12px", justifyContent: "space-between" }}>
                <span>
                  <b>{i + 1}.</b> {it.clip.batterName ?? it.clip.title} · {it.clip.title} · {formatDate(it.clip.gameDate)} {it.clip.matchup}
                </span>
                <span className="row" style={{ gap: 4 }}>
                  <button className="btn small" type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">
                    ↑
                  </button>
                  <button className="btn small" type="button" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label="Move down">
                    ↓
                  </button>
                  <button className="btn small danger" type="button" onClick={() => removeItem.mutate(it.itemId)}>
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <div>
            <button
              className="btn danger"
              type="button"
              onClick={() => {
                if (window.confirm("Delete this playlist? Its share links stop working too.")) del.mutate();
              }}
            >
              Delete playlist
            </button>
          </div>
        </div>
      ) : (
        <ClipPlaylist clips={items.map((i) => i.clip)} emptyText="This playlist is empty." />
      )}

      <div className="grid-2" style={{ marginTop: 32 }}>
        <section className="section panel stack">
          <h3>Download as one video</h3>
          <p className="muted" style={{ margin: 0 }}>
            {playlist.kind === "reel"
              ? "Renders every clip in order behind a title card with the player's name, class, position and stats."
              : "Renders every clip in order, each with a caption."}
          </p>
          <div className="row">
            <select aria-label="Camera angle" value={angle} onChange={(e) => setAngle(e.target.value)}>
              {Object.entries(ANGLE_NAMES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {items.some((i) => i.clip.kind === "plate_appearance") && (
              <select aria-label="Layout" value={layout} onChange={(e) => setLayout(e.target.value as typeof layout)}>
                <option value="standard">Full-frame video</option>
                <option value="pitch_chart">At-bats beside a pitch chart</option>
              </select>
            )}
            <button className="btn primary" type="button" disabled={render.isPending || !items.length} onClick={() => render.mutate()}>
              Render video
            </button>
          </div>
          {layout === "pitch_chart" && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Each at-bat plays beside a strike zone that fills in pitch by pitch, with the count, pitch type, velocity and result.
            </p>
          )}
          {latest && (
            <div>
              {latest.status === "done" && latest.url ? (
                <div className="stack">
                  <video src={latest.url} controls style={{ width: "100%", borderRadius: 4, background: "#000" }} />
                  <a className="btn" href={`${latest.url}?download=1`}>
                    Download MP4 ({clock(latest.durationMs)})
                  </a>
                </div>
              ) : latest.status === "failed" ? (
                <p className="error-text">Rendering failed: {latest.error}</p>
              ) : (
                <span className="status working">Rendering… this takes about a minute per few minutes of video.</span>
              )}
            </div>
          )}
        </section>
        {canEdit && (
          <section className="section panel stack">
            <h3>Share links</h3>
            {!shares.length && <p className="muted" style={{ margin: 0 }}>No links yet.</p>}
            {shares.map((s) => {
              const dead = Boolean(s.revokedAt) || Date.parse(s.expiresAt) < Date.now();
              return (
                <div key={s.token} className="row" style={{ justifyContent: "space-between", borderBottom: "1px solid var(--rule)", paddingBottom: 8 }}>
                  <span>
                    <b>{s.recipient || "Unnamed link"}</b>
                    <br />
                    <span className="muted" style={{ fontSize: 13 }}>
                      {s.views} view{s.views === 1 ? "" : "s"}
                      {s.lastViewedAt && `, last ${formatDateTime(s.lastViewedAt)}`} · {dead ? (s.revokedAt ? "turned off" : "expired") : `expires ${formatDate(s.expiresAt)}`}
                    </span>
                  </span>
                  {!dead && (
                    <span className="row" style={{ gap: 4 }}>
                      <button
                        className="btn small"
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(`${window.location.origin}/share/${s.token}`);
                          toast("Link copied");
                        }}
                      >
                        Copy link
                      </button>
                      <button className="btn small danger" type="button" onClick={() => revoke.mutate(s.token)}>
                        Turn off
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </section>
        )}
      </div>
      <ShareDialog open={sharing} playlistId={id} onClose={() => setSharing(false)} onDone={refresh} />
    </main>
  );
}

function ShareDialog({ open, playlistId, onClose, onDone }: { open: boolean; playlistId: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useSession();
  const [form, setForm] = useState({ recipient: "", expiresInDays: 30, allowDownload: false });
  const [link, setLink] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ path: string }>(`/api/playlists/${playlistId}/share`, { body: { ...form, recipient: form.recipient || null } }),
    onSuccess: (r) => {
      setLink(`${window.location.origin}${r.path}`);
      onDone();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const close = () => {
    setLink(null);
    onClose();
  };
  return (
    <Dialog
      open={open}
      title="Share outside the league"
      onClose={close}
      footer={
        link ? (
          <button className="btn primary" type="button" onClick={close}>
            Done
          </button>
        ) : (
          <>
            <button className="btn" type="button" onClick={close}>
              Cancel
            </button>
            <button className="btn primary" type="button" disabled={create.isPending} onClick={() => create.mutate()}>
              Create link
            </button>
          </>
        )
      }
    >
      {link ? (
        <>
          <p style={{ margin: 0 }}>Send this private link. Anyone with it can watch until it expires or you turn it off.</p>
          <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Share link" />
          <button
            className="btn"
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(link);
              toast("Link copied");
            }}
          >
            Copy link
          </button>
        </>
      ) : (
        <>
          <label className="field">
            <span>Who it's for (only you see this)</span>
            <input value={form.recipient} onChange={(e) => setForm({ ...form, recipient: e.target.value })} placeholder="e.g. Coach Lee, State University" />
          </label>
          <label className="field">
            <span>Link works for</span>
            <select value={form.expiresInDays} onChange={(e) => setForm({ ...form, expiresInDays: Number(e.target.value) })}>
              {[7, 14, 30, 90, 180].map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={form.allowDownload} onChange={(e) => setForm({ ...form, allowDownload: e.target.checked })} />
            Let them download the rendered video
          </label>
        </>
      )}
    </Dialog>
  );
}
