/**
 * Control room (Synergy-style): every camera's preview and audio level, preview → take to switch
 * the program feed, go live / stop, score bug on/off, audio gain, destinations, and the recording
 * settings. One operator at a time; others can take over.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { type Destination, type RecordingConfig, recordingConfigSchema } from "@diamond/shared";
import { type CameraView, type ControlRoom, type GameDetail, api } from "../api";
import { VideoPlayer } from "../components/VideoPlayer";
import { ANGLE_NAMES, clock } from "../format";
import { serverNow, useServerClockSync, useTick } from "../serverClock";
import { useSession } from "../session";

const STATUS: Record<string, { text: string; cls: string }> = {
  idle: { text: "Not recording", cls: "" },
  starting: { text: "Starting…", cls: "working" },
  live: { text: "Live", cls: "live" },
  stopping: { text: "Stopping…", cls: "working" },
  ended: { text: "Ended", cls: "" },
  error: { text: "Problem", cls: "bad" },
};

function Meter({ db }: { db: number | null | undefined }) {
  // -60 dB (silence) … 0 dB (full scale)
  const pct = db === null || db === undefined ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const color = pct > 90 ? "var(--out)" : pct > 70 ? "var(--strike)" : "var(--ball)";
  return (
    <div className="meter" role="meter" aria-label="Audio level" aria-valuemin={-60} aria-valuemax={0} aria-valuenow={db ?? -60}>
      <div style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

function CameraTile({ cam, program, preview, onClick, stamp }: { cam: CameraView; program: boolean; preview: boolean; onClick: () => void; stamp: number }) {
  const online = cam.health?.online;
  return (
    <button type="button" className={`cam${program ? " program" : preview ? " preview" : ""}`} onClick={onClick} aria-pressed={preview} aria-label={`${cam.name}${program ? ", on program" : ""}`}>
      {cam.snapshotUrl ? <img src={`${cam.snapshotUrl}?t=${stamp}`} alt="" /> : <div className="noimg">No picture yet</div>}
      {(program || preview) && <span className="tag">{program ? "PROGRAM" : "PREVIEW"}</span>}
      <div className="meta">
        <span className={`status ${online ? "ready" : cam.health ? "failed" : ""}`} aria-label={online ? "Online" : "Offline"} />
        <b>{cam.name}</b>
        <Meter db={cam.health?.levelDb} />
      </div>
      {cam.health?.error && <div style={{ padding: "0 10px 8px", fontSize: 12, color: "#ffb4ab" }}>{cam.health.error.slice(0, 120)}</div>}
    </button>
  );
}

export function ControlRoomTab({ game }: { game: GameDetail }) {
  const gameId = game.game.id;
  const qc = useQueryClient();
  const { can, toast } = useSession();
  useServerClockSync();
  useTick(1000);
  const q = useQuery({
    queryKey: ["control", gameId],
    queryFn: () => api<ControlRoom>(`/api/games/${gameId}/live`),
    refetchInterval: 2000,
  });
  const [preview, setPreview] = useState<string | null>(null);
  const [stamp, setStamp] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setStamp(Date.now()), 3000);
    return () => clearInterval(t);
  }, []);

  const cr = q.data;
  const mine = Boolean(cr?.lock?.mine);
  // Keep the lock while this page is open and we hold it.
  useEffect(() => {
    if (!mine) return;
    const t = setInterval(() => void api(`/api/games/${gameId}/control/lock`, { body: {} }).catch(() => {}), 20_000);
    return () => clearInterval(t);
  }, [mine, gameId]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["control", gameId] });
  const lock = useMutation({
    mutationFn: (takeover: boolean) => api(`/api/games/${gameId}/control/lock`, { body: { takeover } }),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message, true),
  });
  const release = useMutation({ mutationFn: () => api(`/api/games/${gameId}/control/release`, { method: "POST" }), onSuccess: refresh });
  const command = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/games/${gameId}/control/command`, { body }),
    onSuccess: refresh,
    onError: (e) => toast((e as Error).message, true),
  });

  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!cr) return <p className="muted">Loading the control room…</p>;

  const live = cr.live;
  const st = STATUS[live.status] ?? STATUS.idle!;
  const elapsed = live.startedAt && live.status === "live" ? serverNow() - Date.parse(live.startedAt) : null;
  const programId = live.programCameraId;
  const enabledCams = cr.cameras.filter((c) => c.enabled);

  if (!can.tag) {
    // Coaches, players, parents: just the stream.
    return cr.program ? (
      <VideoPlayer src={cr.program.url} autoPlay caption={cr.program.live ? "Live" : "Recorded stream"} />
    ) : (
      <div className="empty">{live.status === "live" ? "The stream is starting." : "This game isn't streaming right now."}</div>
    );
  }

  if (!cr.fieldId) return <div className="empty">Set a field for this game to stream it.</div>;
  if (!cr.server) {
    return (
      <div className="empty">
        No field server is set up at this game's field yet.
        <div>
          <Link className="btn primary" to="/fields">
            Set up the field
          </Link>
        </div>
      </div>
    );
  }

  const status = cr.server.status;
  const uploadOk = status?.uploadKbps ? status.uploadKbps >= cr.bandwidth.recommendedKbps : null;

  return (
    <>
      <div className="cr-top">
        <span className={`pill ${st.cls}`}>{st.text}</span>
        {elapsed !== null && (
          <span className="clock" aria-label="Game clock">
            {clock(elapsed)}
          </span>
        )}
        <span className={`pill ${cr.server.online ? "ok" : "bad"}`}>
          {cr.server.name}: {cr.server.online ? "online" : "offline"}
        </span>
        {status?.uploadKbps && (
          <span className={`pill ${uploadOk ? "ok" : "working"}`}>
            Upload {(status.uploadKbps / 1000).toFixed(1)} Mbps
          </span>
        )}
        <span style={{ marginLeft: "auto" }} className="row">
          {cr.lock && !mine && <span className="muted">{cr.lock.name} is running the control room.</span>}
          {mine ? (
            <button className="btn small" type="button" onClick={() => release.mutate()}>
              Hand over control
            </button>
          ) : (
            <button className="btn primary" type="button" onClick={() => lock.mutate(Boolean(cr.lock))}>
              {cr.lock ? "Take over" : "Take control"}
            </button>
          )}
        </span>
      </div>
      {live.error && <div className="notice bad">{live.error}</div>}
      {!cr.server.online && <div className="notice bad">The field server isn't checking in. Make sure the press-box computer is on, connected, and running Diamond Insights.</div>}

      <div className="cr-main">
        <div>
          <VideoPlayer
            key={cr.program?.url ?? "none"}
            src={cr.program?.url ?? null}
            autoPlay
            emptyText={live.status === "live" ? "Waiting for the first seconds of the stream…" : "The program feed appears here once you go live."}
            caption={cr.program ? `Program feed${cr.program.live ? ", about 10 seconds behind the field" : ""}` : undefined}
          />
          <div className="cams" role="group" aria-label="Cameras">
            {enabledCams.map((c) => (
              <CameraTile key={c.id} cam={c} program={c.id === programId && live.status === "live"} preview={c.id === preview} stamp={stamp} onClick={() => setPreview(c.id === preview ? null : c.id)} />
            ))}
            {!enabledCams.length && (
              <div className="empty">
                No cameras at this field. <Link to="/fields">Add cameras</Link>
              </div>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="panel stack">
            {live.status === "live" || live.status === "stopping" ? (
              <>
                <button
                  className="take"
                  type="button"
                  disabled={!mine || !preview || preview === programId || command.isPending}
                  onClick={() => {
                    command.mutate({ type: "switch_program", cameraId: preview });
                    setPreview(null);
                  }}
                >
                  {preview && preview !== programId ? `Take ${enabledCams.find((c) => c.id === preview)?.name}` : "Pick a camera to preview"}
                </button>
                <button
                  className="golive stop"
                  type="button"
                  disabled={!mine || live.status === "stopping"}
                  onClick={() => {
                    if (window.confirm("Stop recording and end the stream? Camera recordings upload automatically afterwards.")) command.mutate({ type: "stop" });
                  }}
                >
                  {live.status === "stopping" ? "Stopping…" : "Stop recording"}
                </button>
              </>
            ) : (
              <button className="golive" type="button" disabled={!mine || !cr.server.online || live.status === "starting" || command.isPending} onClick={() => command.mutate({ type: "start" })}>
                {live.status === "starting" ? "Starting cameras…" : live.status === "ended" ? "Record again" : "Go live"}
              </button>
            )}
            {!mine && <p className="muted" style={{ margin: 0, fontSize: 13 }}>Take control to run the stream.</p>}
            <label className="row" style={{ gap: 8 }}>
              <input
                type="checkbox"
                checked={live.overlayVisible}
                disabled={!mine}
                onChange={(e) => command.mutate({ type: "set_overlay", visible: e.target.checked })}
              />
              Show the score bug on the stream
            </label>
            <label className="field">
              <span>Stream audio {live.audioGainDb > 0 ? `+${live.audioGainDb}` : live.audioGainDb} dB</span>
              <input
                type="range"
                min={-20}
                max={10}
                step={1}
                defaultValue={live.audioGainDb}
                disabled={!mine || live.status !== "live"}
                onMouseUp={(e) => command.mutate({ type: "set_gain", db: Number((e.target as HTMLInputElement).value) })}
                onKeyUp={(e) => command.mutate({ type: "set_gain", db: Number((e.target as HTMLInputElement).value) })}
                onTouchEnd={(e) => command.mutate({ type: "set_gain", db: Number((e.target as HTMLInputElement).value) })}
              />
            </label>
          </div>

          <div className="panel stack">
            <h3>Where the stream goes</h3>
            {cr.recording.sendToPlatform && (
              <div className="row">
                <span className={`status ${live.status === "live" ? (cr.program ? "ready" : "working") : ""}`} />
                Diamond Insights (live viewing, tagging and clips)
              </div>
            )}
            {cr.recording.destinations.map((d) => {
              const s = live.destinations[d.id];
              return (
                <div key={d.id} className="row">
                  <span className={`status ${!d.enabled ? "" : live.status !== "live" ? "" : s?.ok === false ? "failed" : "ready"}`} />
                  {d.name}
                  {!d.enabled && <span className="muted">(off)</span>}
                  {s?.ok === false && <span className="error-text" style={{ fontSize: 13 }}>{s.message}</span>}
                </div>
              );
            })}
            {!cr.recording.destinations.length && <p className="muted" style={{ margin: 0 }}>No outside destinations. Add YouTube or Facebook in the settings below.</p>}
          </div>

          {Object.keys(live.uploads).length > 0 && (
            <div className="panel stack">
              <h3>Camera recordings</h3>
              {Object.entries(live.uploads).map(([camId, u]) => (
                <div key={camId} className="stack" style={{ gap: 4 }}>
                  <span style={{ fontSize: 14 }}>
                    {cr.cameras.find((c) => c.id === camId)?.name ?? "Camera"}: {u.status === "done" ? "uploaded, processing for clips" : u.status === "failed" ? `upload failed (${u.message})` : `uploading ${u.pct}%`}
                  </span>
                  <div className="progress">
                    <div style={{ width: `${u.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}

          {cr.overlayUrl && (
            <div className="panel stack">
              <h3>Score bug for OBS or vMix</h3>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                If you produce the stream with OBS instead, add this page as a 1920×1080 browser source. It updates from the pitch log.
              </p>
              <div className="code">{`${window.location.origin}${cr.overlayUrl}`}</div>
              <div className="row">
                <button className="btn small" type="button" onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}${cr.overlayUrl}`).then(() => toast("Overlay link copied"))}>
                  Copy link
                </button>
                <a className="btn small" href={cr.overlayUrl} target="_blank" rel="noreferrer">
                  Open preview
                </a>
              </div>
            </div>
          )}

          {status && (
            <div className="panel">
              <h3 style={{ marginBottom: 8 }}>Field server</h3>
              <dl className="kv">
                <dt>Computer</dt>
                <dd>{status.hostname}</dd>
                <dt>Instant replay</dt>
                <dd>{status.lanAddresses[0] ? `http://${status.lanAddresses[0]}:${status.replayPort} on the field Wi-Fi` : "–"}</dd>
                <dt>Disk free</dt>
                <dd>{status.diskFreeGb !== null ? `${status.diskFreeGb} GB` : "–"}</dd>
                <dt>Switching</dt>
                <dd>{status.seamlessSwitching ? "Seamless" : "Restarts the stream (update FFmpeg)"}</dd>
              </dl>
            </div>
          )}
        </div>
      </div>

      <RecordingSettings gameId={gameId} cr={cr} />
    </>
  );
}

const PRESETS: { name: string; url: string }[] = [
  { name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2" },
  { name: "Facebook", url: "rtmps://live-api-s.facebook.com:443/rtmp" },
  { name: "Twitch", url: "rtmp://live.twitch.tv/app" },
];

function RecordingSettings({ gameId, cr }: { gameId: string; cr: ControlRoom }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [form, setForm] = useState<RecordingConfig>(cr.recording);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setForm(cr.recording);
  }, [cr.recording, dirty]);
  const set = (patch: Partial<RecordingConfig>) => {
    setForm({ ...form, ...patch });
    setDirty(true);
  };
  const setDest = (i: number, patch: Partial<Destination>) => set({ destinations: form.destinations.map((d, j) => (j === i ? { ...d, ...patch } : d)) });
  const save = useMutation({
    mutationFn: () => api<{ recording: RecordingConfig }>(`/api/games/${gameId}/recording`, { method: "PUT", body: recordingConfigSchema.parse(form) }),
    onSuccess: (r) => {
      setForm(r.recording);
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["control", gameId] });
      toast("Settings saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const camOn = (id: string) => !form.cameraIds.length || form.cameraIds.includes(id);
  const outside = form.destinations.filter((d) => d.enabled).length;
  const programCopies = outside + (form.sendToPlatform ? 1 : 0);
  const required = form.programBitrateKbps * programCopies + 3000;
  const recommended = Math.ceil(required * 1.2);
  const measured = cr.server?.status?.uploadKbps ?? null;
  const live = cr.live.status === "live" || cr.live.status === "starting";

  return (
    <details className="settings section" style={{ marginTop: 24 }} open={!cr.recording.destinations.length && cr.live.status === "idle"}>
      <summary>Recording and streaming settings</summary>
      {live && <div className="notice">Changes take effect the next time recording starts.</div>}
      <div className="grid-2">
        <div className="panel stack">
          <h3>When to record</h3>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={form.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
            Start automatically before the game
          </label>
          <div className="grid-2" style={{ gap: 8 }}>
            <label className="field">
              <span>Minutes before first pitch</span>
              <input type="number" min={0} max={120} value={form.startLeadMin} onChange={(e) => set({ startLeadMin: Number(e.target.value) })} />
            </label>
            <label className="field">
              <span>Stop after (minutes)</span>
              <input type="number" min={30} max={600} value={form.maxDurationMin} onChange={(e) => set({ maxDurationMin: Number(e.target.value) })} />
            </label>
          </div>
          <h3 style={{ marginTop: 8 }}>Cameras</h3>
          {cr.cameras.map((c) => (
            <label key={c.id} className="row" style={{ gap: 8 }}>
              <input
                type="checkbox"
                checked={camOn(c.id)}
                onChange={(e) => {
                  const all = cr.cameras.map((x) => x.id);
                  const current = form.cameraIds.length ? form.cameraIds : all;
                  const next = e.target.checked ? [...new Set([...current, c.id])] : current.filter((x) => x !== c.id);
                  set({ cameraIds: next.length === all.length ? [] : next });
                }}
              />
              {c.name} <span className="muted">({ANGLE_NAMES[c.angle] ?? c.angle})</span>
            </label>
          ))}
          <label className="field">
            <span>Camera on the stream at the start</span>
            <select value={form.programCameraId ?? ""} onChange={(e) => set({ programCameraId: e.target.value || null })}>
              <option value="">High home if there is one</option>
              {cr.cameras.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid-2" style={{ gap: 8 }}>
            <label className="field">
              <span>Resolution</span>
              <select value={form.resolution} onChange={(e) => set({ resolution: e.target.value as RecordingConfig["resolution"] })}>
                <option value="1920x1080">1080p</option>
                <option value="1280x720">720p</option>
                <option value="960x540">540p</option>
              </select>
            </label>
            <label className="field">
              <span>Stream bitrate (kbps)</span>
              <input type="number" min={500} max={12000} step={500} value={form.programBitrateKbps} onChange={(e) => set({ programBitrateKbps: Number(e.target.value) })} />
            </label>
            <label className="field">
              <span>Recording bitrate per camera (kbps)</span>
              <input type="number" min={1000} max={40000} step={1000} value={form.isoBitrateKbps} onChange={(e) => set({ isoBitrateKbps: Number(e.target.value) })} />
            </label>
          </div>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={form.overlay} onChange={(e) => set({ overlay: e.target.checked })} />
            Burn the score bug into the stream
          </label>
          {form.overlay && (
            <label className="field">
              <span>Score bug position</span>
              <select value={form.overlayPosition} onChange={(e) => set({ overlayPosition: e.target.value as "top" | "bottom" })}>
                <option value="top">Top left (best for a center-field camera)</option>
                <option value="bottom">Bottom left</option>
              </select>
            </label>
          )}
        </div>

        <div className="panel stack">
          <h3>Stream destinations</h3>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={form.sendToPlatform} onChange={(e) => set({ sendToPlatform: e.target.checked })} />
            Stream to Diamond Insights (live viewing and live clips)
          </label>
          {form.destinations.map((d, i) => (
            <div key={d.id} className="stack" style={{ gap: 6, borderTop: "1px solid var(--rule)", paddingTop: 10 }}>
              <div className="row">
                <input aria-label="Destination name" value={d.name} onChange={(e) => setDest(i, { name: e.target.value })} style={{ flex: 1 }} />
                <label className="row" style={{ gap: 6 }}>
                  <input type="checkbox" checked={d.enabled} onChange={(e) => setDest(i, { enabled: e.target.checked })} />
                  On
                </label>
                <button type="button" className="btn small danger" onClick={() => set({ destinations: form.destinations.filter((_, j) => j !== i) })}>
                  Remove
                </button>
              </div>
              <input aria-label="Server address" value={d.url} onChange={(e) => setDest(i, { url: e.target.value })} placeholder="rtmp://…" />
              <input
                aria-label="Stream key"
                type="password"
                autoComplete="off"
                value={d.key ?? ""}
                onFocus={(e) => d.key?.startsWith("••••") && e.target.select()}
                onChange={(e) => setDest(i, { key: e.target.value })}
                placeholder="Stream key"
              />
            </div>
          ))}
          <div className="row">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className="btn small"
                disabled={form.destinations.length >= 4}
                onClick={() => set({ destinations: [...form.destinations, { id: `${p.name.toLowerCase()}-${Date.now().toString(36)}`, name: p.name, url: p.url, key: "", enabled: true }] })}
              >
                Add {p.name}
              </button>
            ))}
            <button
              type="button"
              className="btn small"
              disabled={form.destinations.length >= 4}
              onClick={() => set({ destinations: [...form.destinations, { id: `custom-${Date.now().toString(36)}`, name: "Custom RTMP", url: "rtmp://", key: "", enabled: true }] })}
            >
              Add other
            </button>
          </div>
          <div className="notice" style={{ marginBottom: 0, ...(measured !== null && measured < recommended ? {} : { borderLeftColor: "var(--ball)", background: "#edf5ee" }) }}>
            This setup needs about <b>{(required / 1000).toFixed(1)} Mbps</b> of upload; plan for <b>{(recommended / 1000).toFixed(1)} Mbps</b> to be safe.
            {measured !== null && (
              <>
                {" "}
                The field measured <b>{(measured / 1000).toFixed(1)} Mbps</b>
                {measured < recommended ? ", so lower the stream bitrate or turn off a destination." : "."}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn primary" type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          Save settings
        </button>
        {dirty && (
          <button className="btn" type="button" onClick={() => setDirty(false)}>
            Discard changes
          </button>
        )}
      </div>
    </details>
  );
}
