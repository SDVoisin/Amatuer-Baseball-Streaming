/**
 * Video files for a game: upload (chunked, resumable), processing status, and camera sync.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { CAMERA_ANGLES } from "@diamond/shared";
import { ApiError, type Asset, type GameDetail, api } from "../api";
import { ANGLE_NAMES, clock } from "../format";
import { useSession } from "../session";

const CHUNK = 8 * 1024 * 1024;
const pendingKey = (gameId: string) => `diamond.uploads.${gameId}`;

type Pending = { assetId: string; name: string; size: number; angle: string; follows?: string | null };

/** Camcorder files sort in recording order by name (00033.MTS, 00034.MTS…). */
const byName = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true });

function loadPending(gameId: string): Pending[] {
  try {
    return JSON.parse(localStorage.getItem(pendingKey(gameId)) ?? "[]");
  } catch {
    return [];
  }
}
function savePending(gameId: string, list: Pending[]) {
  try {
    localStorage.setItem(pendingKey(gameId), JSON.stringify(list));
  } catch {
    /* storage unavailable: resume just won't survive a reload */
  }
}

async function sendChunks(assetId: string, file: File, from: number, onProgress: (bytes: number) => void) {
  let offset = from;
  let failures = 0;
  while (offset < file.size) {
    const chunk = file.slice(offset, Math.min(offset + CHUNK, file.size));
    try {
      const r = await api<{ receivedBytes: number }>(`/api/assets/${assetId}/upload?offset=${offset}`, {
        method: "PUT",
        raw: chunk,
        headers: { "content-type": "application/octet-stream" },
      });
      offset = r.receivedBytes;
      failures = 0;
      onProgress(offset);
    } catch (err) {
      const m = err instanceof ApiError ? err.message.match(/Resume from byte (\d+)/) : null;
      if (m) {
        offset = Number(m[1]);
        continue;
      }
      if (++failures > 5) throw err;
      // Field connections drop: back off and try the same chunk again.
      await new Promise((r) => setTimeout(r, 1000 * 2 ** failures));
    }
  }
}

export function GameVideoTab({ game }: { game: GameDetail }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const [angle, setAngle] = useState<string>("cf");
  const [offsetSec, setOffsetSec] = useState("0");
  const [progress, setProgress] = useState<{ name: string; sent: number; size: number; index: number; count: number } | null>(null);
  const [chosen, setChosen] = useState<File[]>([]);
  const [continuous, setContinuous] = useState(true);
  const refresh = () => qc.invalidateQueries({ queryKey: ["game", game.game.id] });

  /** Upload one file (resuming if it was started before). Returns its asset id. */
  const uploadOne = async (file: File, follows: string | null, index: number, count: number): Promise<string> => {
    const gameId = game.game.id;
    let pending = loadPending(gameId);
    let match = pending.find((p) => p.name === file.name && p.size === file.size && p.angle === angle);
    let from = 0;
    if (match) {
      const { asset } = await api<{ asset: Asset & { receivedBytes: number } }>(`/api/assets/${match.assetId}`).catch(() => ({ asset: null as never }));
      if (asset && asset.status === "uploading") from = asset.receivedBytes;
      else if (asset && asset.status !== "failed") return asset.id; // already uploaded
      else match = undefined;
    }
    if (!match) {
      const { asset } = await api<{ asset: Asset }>(`/api/games/${gameId}/assets`, {
        body: {
          filename: file.name,
          sizeBytes: file.size,
          angle,
          ...(follows ? { followsAssetId: follows } : { offsetMs: Math.round(Number(offsetSec || 0) * 1000) }),
        },
      });
      match = { assetId: asset.id, name: file.name, size: file.size, angle, follows };
      pending = [...pending.filter((p) => p.assetId !== asset.id), match];
      savePending(gameId, pending);
      refresh();
    }
    setProgress({ name: file.name, sent: from, size: file.size, index, count });
    await sendChunks(match.assetId, file, from, (sent) => setProgress({ name: file.name, sent, size: file.size, index, count }));
    await api(`/api/assets/${match.assetId}/complete`, { method: "POST" });
    savePending(gameId, loadPending(gameId).filter((p) => p.assetId !== match!.assetId));
    return match.assetId;
  };

  const upload = async (files: File[]) => {
    const ordered = [...files].sort(byName);
    let prev: string | null = null;
    try {
      for (const [i, f] of ordered.entries()) {
        const id = await uploadOne(f, continuous && i > 0 ? prev : null, i, ordered.length);
        prev = id;
        refresh();
      }
      toast(ordered.length > 1 ? `All ${ordered.length} files uploaded. Processing the video now.` : "Upload complete. Processing the video now.");
      setChosen([]);
    } catch (err) {
      toast(`Upload stopped: ${(err as Error).message}. Choose the same files again to resume.`, true);
    } finally {
      setProgress(null);
      refresh();
    }
  };

  const setOffset = useMutation({
    mutationFn: ({ id, offsetMs }: { id: string; offsetMs: number }) => api(`/api/assets/${id}`, { method: "PATCH", body: { offsetMs } }),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message, true),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api(`/api/assets/${id}/retry`, { method: "POST" }),
    onSuccess: refresh,
  });

  const processing = game.assets.some((a) => a.status === "uploaded" || a.status === "processing");

  return (
    <div className="grid-2">
      <section className="section">
        <h2 style={{ marginBottom: 12 }}>Camera files</h2>
        {!game.assets.length && <div className="empty">No video uploaded for this game yet.</div>}
        <div className="stack">
          {game.assets.map((a) => (
            <div key={a.id} className="panel stack">
              <div className="row">
                <strong>{ANGLE_NAMES[a.angle] ?? a.angle}</strong>
                <span className={`status ${a.status === "ready" ? "ready" : a.status === "failed" ? "failed" : "working"}`}>
                  {a.status === "uploading" ? `Uploading ${Math.round((a.receivedBytes / a.sizeBytes) * 100)}%` : a.status === "ready" ? `Ready, ${clock(a.durationMs)}` : a.status === "failed" ? "Processing failed" : "Processing"}
                </span>
                <span className="muted" style={{ marginLeft: "auto", fontSize: 13 }}>
                  {a.originalFilename}
                </span>
              </div>
              {a.error && <p className="error-text" style={{ margin: 0, fontSize: 13 }}>{a.error.slice(0, 300)}</p>}
              {a.status === "failed" && (
                <button className="btn small" type="button" onClick={() => retry.mutate(a.id)}>
                  Try processing again
                </button>
              )}
              <div className="row" style={{ fontSize: 14 }}>
                <span>
                  {a.offsetPending ? (
                    <>Goes right after {game.assets.find((x) => x.id === a.followsAssetId)?.originalFilename ?? "the previous file"}, once that file is processed</>
                  ) : (
                    <>
                      Starts at game clock <b className="num">{clock(a.offsetMs, true)}</b>
                      {a.followsAssetId && <span className="muted"> (right after {game.assets.find((x) => x.id === a.followsAssetId)?.originalFilename ?? "the previous file"})</span>}
                    </>
                  )}
                </span>
                {!a.offsetPending && [-1000, -100, 100, 1000].map((d) => (
                  <button key={d} type="button" className="btn small" onClick={() => setOffset.mutate({ id: a.id, offsetMs: a.offsetMs + d })}>
                    {d > 0 ? "+" : "−"}
                    {Math.abs(d) / 1000}s
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {processing && (
          <button className="btn small" type="button" style={{ marginTop: 12 }} onClick={refresh}>
            Check processing status
          </button>
        )}
      </section>
      <section className="section">
        <h2 style={{ marginBottom: 12 }}>Upload a camera file</h2>
        <div className="panel stack">
          <label className="field">
            <span>Camera angle</span>
            <select value={angle} onChange={(e) => setAngle(e.target.value)}>
              {CAMERA_ANGLES.filter((a) => a !== "program").map((a) => (
                <option key={a} value={a}>
                  {ANGLE_NAMES[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Where {chosen.length > 1 && continuous ? "the first file" : "this file"} starts on the game clock (seconds)</span>
            <input type="number" step="0.1" value={offsetSec} onChange={(e) => setOffsetSec(e.target.value)} />
          </label>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Use 0 for the camera the pitches were tagged against. For other angles, enter how many seconds after that camera this one started recording, then fine-tune with the buttons once it's processed.
          </p>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept="video/*,.mts,.m2ts,.ts,.mkv"
            className="visually-hidden"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])].sort(byName);
              e.target.value = "";
              if (files.length === 1) void upload(files);
              else if (files.length > 1) setChosen(files);
            }}
          />
          {chosen.length > 1 && !progress ? (
            <div className="stack" style={{ gap: 8 }}>
              <strong style={{ fontSize: 14 }}>{chosen.length} files, in this order</strong>
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 14 }}>
                {chosen.map((f) => (
                  <li key={f.name}>
                    {f.name} <span className="muted">({(f.size / 1e9).toFixed(2)} GB)</span>
                  </li>
                ))}
              </ol>
              <label className="row" style={{ gap: 8, fontSize: 14 }}>
                <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} />
                One continuous recording, split into files by the camera (each file starts where the last one ends)
              </label>
              <div className="row">
                <button className="btn primary" type="button" onClick={() => void upload(chosen)}>
                  Upload {chosen.length} files
                </button>
                <button className="btn" type="button" onClick={() => setChosen([])}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button className="btn primary" type="button" disabled={Boolean(progress)} onClick={() => fileRef.current?.click()}>
              Choose video files
            </button>
          )}
          {progress && (
            <div className="stack" style={{ gap: 6 }}>
              <span style={{ fontSize: 14 }}>
                {progress.count > 1 ? `File ${progress.index + 1} of ${progress.count}: ` : "Uploading "}
                {progress.name}: {Math.round((progress.sent / progress.size) * 100)}%
              </span>
              <div className="progress" role="progressbar" aria-valuenow={Math.round((progress.sent / progress.size) * 100)} aria-valuemin={0} aria-valuemax={100}>
                <div style={{ width: `${(progress.sent / progress.size) * 100}%` }} />
              </div>
              <span className="muted" style={{ fontSize: 13 }}>
                Keep this tab open. If the connection drops, choose the same files again and it picks up where it stopped.
              </span>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
