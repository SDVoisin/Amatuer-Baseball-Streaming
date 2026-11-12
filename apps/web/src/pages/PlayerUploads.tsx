/**
 * A player's uploaded video: last season's clipped highlights as a reference, and development
 * video (bullpens, cage work, lifts). Staff upload several files at once and choose who sees them;
 * anyone who can see a video can play it in slow motion or open it side by side in Compare.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { DEV_VIDEO_KINDS, UPLOAD_CATEGORIES } from "@diamond/shared";
import { api } from "../api";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { VideoPlayer } from "../components/VideoPlayer";
import { type DevVideo, formatDay, today } from "../dev/types";
import { useSession } from "../session";
import { queueUploads, useUploads } from "../upload-queue";

const KIND_LABEL = Object.fromEntries(DEV_VIDEO_KINDS.map((k) => [k.key, k.label]));
const CATEGORY_LABEL: Record<string, string> = { highlight: "Highlight", development: "Development" };

export function usePlayerUploads(playerId: string, enabled = true) {
  return useQuery({
    queryKey: ["uploads", playerId],
    enabled: enabled && Boolean(playerId),
    queryFn: () => api<{ videos: DevVideo[] }>(`/api/players/${playerId}/uploads`),
    // Keep checking while a video is processing.
    refetchInterval: (q) => (q.state.data?.videos.some((v) => v.status !== "ready" && v.status !== "failed") ? 4000 : false),
  });
}

/** A frame from the middle of the video, cut from its thumbnail sheet. */
export function Thumb({ v }: { v: DevVideo }) {
  const s = v.playback?.sprites as { baseUrl: string; count: number; intervalSec: number; cols: number; rows: number } | null | undefined;
  if (!s) return <span className="thumb empty" aria-hidden="true" />;
  const perSheet = s.cols * s.rows;
  const index = Math.min(Math.floor(((v.durationMs ?? 0) / 2000) / s.intervalSec), s.count * perSheet - 1);
  const sheet = Math.floor(index / perSheet);
  const cell = index % perSheet;
  const [col, row] = [cell % s.cols, Math.floor(cell / s.cols)];
  return (
    <span
      className="thumb"
      aria-hidden="true"
      style={{
        backgroundImage: `url(${s.baseUrl}sprite_${String(sheet + 1).padStart(3, "0")}.jpg)`,
        backgroundSize: `${s.cols * 100}% ${s.rows * 100}%`,
        backgroundPosition: `${(col / (s.cols - 1)) * 100}% ${(row / (s.rows - 1)) * 100}%`,
      }}
    />
  );
}

export function PlayerUploads({ playerId, playerName }: { playerId: string; playerName: string }) {
  const { can, toast } = useSession();
  const qc = useQueryClient();
  const q = usePlayerUploads(playerId);
  const queue = useUploads(playerId);
  const [category, setCategory] = useState("");
  const [kind, setKind] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState<DevVideo | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => api(`/api/dev-videos/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["uploads", playerId] });
      toast("Video deleted");
    },
  });

  const all = q.data?.videos ?? [];
  const videos = all.filter((v) => (!category || v.category === category) && (!kind || v.kind === kind));
  const ready = videos.filter((v) => v.playback);
  const playing = ready.find((v) => v.id === current) ?? ready[0];
  const kinds = DEV_VIDEO_KINDS.filter((k) => all.some((v) => v.kind === k.key));
  const categories = UPLOAD_CATEGORIES.filter((c) => all.some((v) => v.category === c.key));
  const active = queue.filter((u) => u.state === "waiting" || u.state === "sending");

  return (
    <>
      <div className="uploads-head">
        <div className="filter-bar" style={{ margin: 0 }}>
          {categories.length > 1 && (
            <div className="chip-row" role="group" aria-label="Highlights or development">
              <button type="button" className="chip" aria-pressed={!category} onClick={() => setCategory("")}>
                All
              </button>
              {categories.map((c) => (
                <button key={c.key} type="button" className="chip" aria-pressed={category === c.key} onClick={() => setCategory(c.key)}>
                  {c.label}
                </button>
              ))}
            </div>
          )}
          {kinds.length > 1 && (
            <div className="chip-row" role="group" aria-label="What's in the video">
              <button type="button" className="chip" aria-pressed={!kind} onClick={() => setKind("")}>
                Any type
              </button>
              {kinds.map((k) => (
                <button key={k.key} type="button" className="chip" aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>
                  {k.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="actions">
          {ready.length > 0 && (
            <Link className="btn" to={`/compare?player=${playerId}${playing ? `&a=up:${playing.id}` : ""}`}>
              <Icon name="compare" size={18} />
              Compare
            </Link>
          )}
          {can.coach && (
            <button className="btn primary" type="button" onClick={() => setUploadOpen(true)}>
              <Icon name="upload" size={18} />
              Upload videos
            </button>
          )}
        </div>
      </div>

      {active.length > 0 && (
        <ul className="upload-queue" aria-label="Uploads in progress">
          {active.map((u) => (
            <li key={u.key}>
              <span>{u.name}</span>
              <div className="progress" aria-label={`${u.name} ${u.pct}%`}>
                <div style={{ width: `${u.pct}%` }} />
              </div>
              <small className="muted">{u.state === "waiting" ? "Waiting" : `${u.pct}%`}</small>
            </li>
          ))}
          <li className="muted" style={{ fontSize: 13 }}>
            Keep this tab open until uploads finish. You can keep working in the app meanwhile.
          </li>
        </ul>
      )}
      {queue
        .filter((u) => u.state === "failed")
        .map((u) => (
          <p key={u.key} className="error-text">
            {u.name} didn't upload: {u.error}
          </p>
        ))}

      {q.isLoading && <p className="muted">Loading videos…</p>}
      {q.data && !all.length && !active.length && (
        <div className="empty">
          {can.coach ? (
            <>
              No uploaded video for {playerName} yet. Upload last season's highlights as a reference, or bullpens, swings and lifts from a phone.
              <div>
                <button className="btn primary" type="button" onClick={() => setUploadOpen(true)}>
                  Upload videos
                </button>
              </div>
            </>
          ) : (
            "No videos have been shared yet."
          )}
        </div>
      )}

      {playing && (
        <div className="upload-stage">
          <VideoPlayer
            src={playing.playback!.url}
            fps={playing.fps}
            caption={
              <span>
                <b>{playing.title}</b> {CATEGORY_LABEL[playing.category]}, {KIND_LABEL[playing.kind]?.toLowerCase()}, {formatDay(playing.recordedOn, { month: "short", day: "numeric", year: "numeric" })}
              </span>
            }
          />
          <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            <Link className="btn small" to={`/compare?player=${playerId}&a=up:${playing.id}`}>
              <Icon name="compare" size={16} />
              Compare with another video
            </Link>
            {can.coach && (
              <button className="btn small" type="button" onClick={() => setEditing(playing)}>
                Edit details
              </button>
            )}
            <span className="muted" style={{ fontSize: 13 }}>
              Slow motion: 0.1×, 0.25× and 0.5× under the video. Step frame by frame with the Frame buttons or the , and . keys.
            </span>
          </div>
          {playing.notes && <p style={{ whiteSpace: "pre-wrap" }}>{playing.notes}</p>}
        </div>
      )}

      {videos.length > 0 && (
        <ul className="upload-grid">
          {videos.map((v) => (
            <li key={v.id} className={v.id === playing?.id ? "current" : undefined}>
              <button type="button" className="upload-card" disabled={!v.playback} onClick={() => setCurrent(v.id)} aria-current={v.id === playing?.id}>
                <Thumb v={v} />
                {v.category === "highlight" && <span className="tag">Highlight</span>}
                <span className="upload-meta">
                  <b>{v.title}</b>
                  <small className="muted">
                    {KIND_LABEL[v.kind]}, {formatDay(v.recordedOn, { month: "short", year: "numeric" })}
                    {v.durationMs ? `, ${Math.round(v.durationMs / 1000)} s` : ""}
                    {can.coach && !v.shared ? ", staff only" : ""}
                  </small>
                  <VideoStatus v={v} pct={queue.find((u) => u.videoId === v.id)?.pct} />
                </span>
              </button>
              {can.coach && (
                <button
                  className="btn small ghost card-delete"
                  type="button"
                  onClick={() => window.confirm(`Delete "${v.title}"? This can't be undone.`) && del.mutate(v.id)}
                  aria-label={`Delete ${v.title}`}
                >
                  <Icon name="close" size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {can.coach && (
        <>
          <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} playerId={playerId} playerName={playerName} />
          <EditDialog video={editing} onClose={() => setEditing(null)} />
        </>
      )}
    </>
  );
}

function VideoStatus({ v, pct }: { v: DevVideo; pct?: number }) {
  if (v.status === "ready") return null;
  if (v.status === "uploading") return <span className="pill working">Uploading {pct ?? Math.round((100 * v.receivedBytes) / v.sizeBytes)}%</span>;
  if (v.status === "failed") return <span className="pill bad" title={v.error ?? undefined}>Couldn't process</span>;
  return <span className="pill working">Processing</span>;
}

function UploadDialog({ open, onClose, playerId, playerName }: { open: boolean; onClose: () => void; playerId: string; playerName: string }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const lastSeason = `${new Date().getFullYear() - (new Date().getMonth() < 8 ? 1 : 0)}-07-01`;
  const blank = { category: "highlight", kind: "hitting", recordedOn: lastSeason, shared: true, title: "", notes: "" };
  const [f, setF] = useState(blank);
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  useEffect(() => {
    if (open) {
      setFiles([]);
      setF((x) => ({ ...x, title: "", notes: "" }));
    }
  }, [open]);
  const pick = (list: FileList | null) => setFiles([...(list ?? [])].filter((x) => x.type.startsWith("video/") || /\.(mp4|mov|m4v|avi|mkv|webm)$/i.test(x.name)));
  const start = () => {
    const meta = { kind: f.kind, category: f.category, shared: f.shared, recordedOn: f.recordedOn, notes: f.notes || null, title: f.title || undefined };
    void queueUploads(playerId, files, meta, () => qc.invalidateQueries({ queryKey: ["uploads", playerId] }));
    toast(files.length === 1 ? "Uploading. It'll be ready to play after processing." : `Uploading ${files.length} videos. They'll be ready to play after processing.`);
    onClose();
  };
  const setCategory = (category: string) => setF({ ...f, category, shared: category === "highlight", recordedOn: category === "highlight" ? lastSeason : today() });
  return (
    <Dialog
      open={open}
      title={`Upload video for ${playerName}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!files.length} onClick={start}>
            {files.length > 1 ? `Upload ${files.length} videos` : "Upload"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="seg" role="radiogroup" aria-label="What are you uploading?">
          {UPLOAD_CATEGORIES.map((c) => (
            <button key={c.key} type="button" role="radio" aria-checked={f.category === c.key} onClick={() => setCategory(c.key)}>
              <b>{c.label}</b>
              <small>{c.key === "highlight" ? "Clipped game moments, like last season's" : "Bullpens, cage work, lifts"}</small>
            </button>
          ))}
        </div>
        <label
          className={`dropzone${drag ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files);
          }}
        >
          <Icon name="upload" size={26} />
          <b>{files.length ? `${files.length} ${files.length === 1 ? "video" : "videos"} chosen` : "Choose videos or drop them here"}</b>
          <small className="muted">{files.length ? files.map((x) => x.name).join(", ") : "Pick several clips at once; each becomes its own video."}</small>
          <input ref={fileRef} className="sr-only" type="file" accept="video/*" multiple onChange={(e) => pick(e.target.files)} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>What's in {files.length > 1 ? "them" : "it"}</span>
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {DEV_VIDEO_KINDS.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{f.category === "highlight" ? "When (roughly)" : "Recorded"}</span>
            <input type="date" value={f.recordedOn} onChange={(e) => setF({ ...f, recordedOn: e.target.value })} />
          </label>
        </div>
        {files.length <= 1 && (
          <label className="field">
            <span>Title (optional)</span>
            <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={f.category === "highlight" ? "Double to the gap vs Mets" : "Cage, side view"} />
          </label>
        )}
        <label className="field">
          <span>Notes (optional)</span>
          <textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </label>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={f.shared} onChange={(e) => setF({ ...f, shared: e.target.checked })} />
          Let {playerName.split(" ")[0]} and family see {files.length > 1 ? "these" : "this"} too
        </label>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Staff always see uploaded video. Files upload in the background, so you can close this and keep working.
        </p>
      </div>
    </Dialog>
  );
}

function EditDialog({ video, onClose }: { video: DevVideo | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [f, setF] = useState({ title: "", kind: "", category: "", recordedOn: "", notes: "", shared: false });
  useEffect(() => {
    if (video) setF({ title: video.title, kind: video.kind, category: video.category, recordedOn: video.recordedOn, notes: video.notes ?? "", shared: video.shared });
  }, [video]);
  const save = useMutation({
    mutationFn: () => api(`/api/dev-videos/${video!.id}`, { method: "PATCH", body: { ...f, notes: f.notes || null } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["uploads", video!.playerId] });
      toast("Saved");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={Boolean(video)}
      title="Edit video details"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!f.title.trim() || save.isPending} onClick={() => save.mutate()}>
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Title</span>
          <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Category</span>
            <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {UPLOAD_CATEGORIES.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>What's in it</span>
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {DEV_VIDEO_KINDS.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Date</span>
          <input type="date" value={f.recordedOn} onChange={(e) => setF({ ...f, recordedOn: e.target.value })} />
        </label>
        <label className="field">
          <span>Notes</span>
          <textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </label>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={f.shared} onChange={(e) => setF({ ...f, shared: e.target.checked })} />
          The player and family can see it
        </label>
      </div>
    </Dialog>
  );
}
