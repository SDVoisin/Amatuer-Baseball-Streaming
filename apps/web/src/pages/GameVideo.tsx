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

type Pending = { assetId: string; name: string; size: number; angle: string };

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
  const [progress, setProgress] = useState<{ name: string; sent: number; size: number } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["game", game.game.id] });

  const upload = async (file: File) => {
    const gameId = game.game.id;
    let pending = loadPending(gameId);
    let match = pending.find((p) => p.name === file.name && p.size === file.size && p.angle === angle);
    let from = 0;
    try {
      if (match) {
        const { asset } = await api<{ asset: Asset & { receivedBytes: number } }>(`/api/assets/${match.assetId}`).catch(() => ({ asset: null as never }));
        if (asset && asset.status === "uploading") from = asset.receivedBytes;
        else match = undefined;
      }
      if (!match) {
        const { asset } = await api<{ asset: Asset }>(`/api/games/${gameId}/assets`, {
          body: { filename: file.name, sizeBytes: file.size, angle, offsetMs: Math.round(Number(offsetSec || 0) * 1000) },
        });
        match = { assetId: asset.id, name: file.name, size: file.size, angle };
        pending = [...pending.filter((p) => p.assetId !== asset.id), match];
        savePending(gameId, pending);
        refresh();
      }
      setProgress({ name: file.name, sent: from, size: file.size });
      await sendChunks(match.assetId, file, from, (sent) => setProgress({ name: file.name, sent, size: file.size }));
      await api(`/api/assets/${match.assetId}/complete`, { method: "POST" });
      savePending(gameId, loadPending(gameId).filter((p) => p.assetId !== match!.assetId));
      toast("Upload complete. Processing the video now.");
    } catch (err) {
      toast(`Upload stopped: ${(err as Error).message}. Choose the same file again to resume.`, true);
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
                  Starts at game clock <b className="num">{clock(a.offsetMs, true)}</b>
                </span>
                {[-1000, -100, 100, 1000].map((d) => (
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
              {CAMERA_ANGLES.map((a) => (
                <option key={a} value={a}>
                  {ANGLE_NAMES[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Where this file starts on the game clock (seconds)</span>
            <input type="number" step="0.1" value={offsetSec} onChange={(e) => setOffsetSec(e.target.value)} />
          </label>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Use 0 for the camera the pitches were tagged against. For other angles, enter how many seconds after that camera this one started recording, then fine-tune with the buttons once it's processed.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept="video/*,.mts,.m2ts,.ts,.mkv"
            className="visually-hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          <button className="btn primary" type="button" disabled={Boolean(progress)} onClick={() => fileRef.current?.click()}>
            Choose video file
          </button>
          {progress && (
            <div className="stack" style={{ gap: 6 }}>
              <span style={{ fontSize: 14 }}>
                Uploading {progress.name}: {Math.round((progress.sent / progress.size) * 100)}%
              </span>
              <div className="progress" role="progressbar" aria-valuenow={Math.round((progress.sent / progress.size) * 100)} aria-valuemin={0} aria-valuemax={100}>
                <div style={{ width: `${(progress.sent / progress.size) * 100}%` }} />
              </div>
              <span className="muted" style={{ fontSize: 13 }}>
                Keep this tab open. If the connection drops, choose the same file again and it picks up where it stopped.
              </span>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
