/**
 * Fields: the press-box computer (field server) at each ballpark, its cameras, and its health.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CAMERA_ANGLES } from "@diamond/shared";
import { type CameraView, type FieldView, api } from "../api";
import { Dialog } from "../components/Dialog";
import { ANGLE_NAMES, formatDateTime } from "../format";
import { useSession } from "../session";

const INPUT_HELP = [
  ["rtsp://192.168.1.20:554/stream1", "IP camera (RTSP)"],
  ["srt://192.168.1.21:9000", "SRT encoder or camera"],
  ["v4l2:/dev/video0", "HDMI capture card on Linux (add |alsa:hw:1 for its audio)"],
  ["decklink:DeckLink Mini Recorder", "Blackmagic SDI/HDMI capture card"],
  ["avfoundation:0:0", "Capture device on a Mac"],
  ["dshow:video=USB Capture HDMI", "Capture device on Windows"],
  ["test:cf", "Test pattern (for trying things out)"],
];

export function FieldsPage() {
  const { can, toast } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["fields"], queryFn: () => api<{ fields: FieldView[] }>("/api/fields"), refetchInterval: 10_000 });
  const [camDialog, setCamDialog] = useState<{ fieldId: string; cam: CameraView | null } | null>(null);
  const [serverDialog, setServerDialog] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["fields"] });

  const delCam = useMutation({ mutationFn: (id: string) => api(`/api/cameras/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const netTest = useMutation({
    mutationFn: (id: string) => api(`/api/field-servers/${id}/network-test`, { method: "POST" }),
    onSuccess: () => toast("Network test sent. The result shows here in about a minute."),
    onError: (e) => toast((e as Error).message, true),
  });
  const removeServer = useMutation({ mutationFn: (id: string) => api(`/api/field-servers/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const [fieldDialog, setFieldDialog] = useState<{ field: FieldView | null } | null>(null);

  return (
    <main className="page">
      <div className="page-head">
        <h1>Fields</h1>
        {can.admin && (
          <div className="actions">
            <button className="btn primary" type="button" onClick={() => setFieldDialog({ field: null })}>
              Add field
            </button>
          </div>
        )}
      </div>
      <p className="muted" style={{ marginTop: -12, maxWidth: "70ch" }}>
        Each field has a computer in the press box running the Diamond Insights field server. It records every camera, streams the game, and uploads the recordings afterwards.
      </p>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.data && !q.data.fields.length && (
        <div className="empty">
          <p>No fields yet. Add each ballpark the league plays at; games, cameras and field servers belong to a field.</p>
        </div>
      )}
      {fieldDialog && <FieldDialog field={fieldDialog.field} onClose={() => setFieldDialog(null)} />}
      {q.data?.fields.map((f) => {
        const server = f.servers[0];
        const st = server?.status;
        return (
          <section key={f.id} className="section">
            <div className="page-head" style={{ marginBottom: 12 }}>
              <div>
                <h2>{f.name}</h2>
                {f.address && <p className="muted" style={{ margin: "4px 0 0" }}>{f.address}</p>}
              </div>
              <div className="actions">
                {can.admin && (
                  <button className="btn ghost" type="button" onClick={() => setFieldDialog({ field: f })}>
                    Edit field
                  </button>
                )}
                {can.tag && (
                  <button className="btn" type="button" onClick={() => setCamDialog({ fieldId: f.id, cam: null })}>
                    Add camera
                  </button>
                )}
                {can.admin && (
                  <button className="btn" type="button" onClick={() => setServerDialog(f.id)}>
                    {server ? "Replace field server" : "Set up field server"}
                  </button>
                )}
              </div>
            </div>
            <div className="grid-2">
              <div className="panel stack">
                <h3>Field server</h3>
                {!server ? (
                  <p className="muted" style={{ margin: 0 }}>
                    {can.admin ? "Not set up yet. Use Set up field server to connect the press box computer." : "Not set up yet. A league admin can connect the press box computer here."}
                  </p>
                ) : (
                  <>
                    <div className="row">
                      <span className={`pill ${server.online ? "ok" : "bad"}`}>{server.online ? "Online" : "Offline"}</span>
                      <b>{server.name}</b>
                    </div>
                    <dl className="kv">
                      <dt>Last check-in</dt>
                      <dd>{server.lastSeenAt ? formatDateTime(server.lastSeenAt) : "Never"}</dd>
                      {st && (
                        <>
                          <dt>Computer</dt>
                          <dd>
                            {st.hostname}, field server {st.agentVersion}
                          </dd>
                          <dt>Upload speed</dt>
                          <dd>{st.uploadKbps ? `${(st.uploadKbps / 1000).toFixed(1)} Mbps (tested ${st.uploadTestedAt ? formatDateTime(st.uploadTestedAt) : "–"})` : "Not tested"}</dd>
                          <dt>Disk free</dt>
                          <dd>{st.diskFreeGb !== null ? `${st.diskFreeGb} GB` : "–"}</dd>
                          <dt>Camera switching</dt>
                          <dd>{st.seamlessSwitching ? "Seamless" : "Restarts the stream (install an FFmpeg build with ZeroMQ)"}</dd>
                          <dt>Instant replay</dt>
                          <dd>{st.lanAddresses.length ? st.lanAddresses.map((a) => `http://${a}:${st.replayPort}`).join(", ") : "–"}</dd>
                          <dt>Recording now</dt>
                          <dd>{st.recordingGameId ? "Yes" : "No"}</dd>
                        </>
                      )}
                      <dt>Token</dt>
                      <dd>ends in {server.tokenHint}</dd>
                    </dl>
                    {can.tag && (
                      <div className="row">
                        <button className="btn small" type="button" disabled={!server.online} onClick={() => netTest.mutate(server.id)}>
                          Test upload speed
                        </button>
                        {can.admin && (
                          <button
                            className="btn small danger"
                            type="button"
                            onClick={() => {
                              if (window.confirm("Remove this field server? Its token stops working.")) removeServer.mutate(server.id);
                            }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
              <div className="panel stack">
                <h3>Cameras</h3>
                {!f.cameras.length && <p className="muted" style={{ margin: 0 }}>No cameras yet.</p>}
                {f.cameras.map((c) => (
                  <div key={c.id} className="row" style={{ alignItems: "flex-start", borderBottom: "1px solid var(--rule)", paddingBottom: 10 }}>
                    {c.snapshotUrl ? (
                      <img src={c.snapshotUrl} alt="" width={120} style={{ aspectRatio: "16/9", objectFit: "cover", borderRadius: 4, background: "#000" }} />
                    ) : (
                      <div style={{ width: 120, aspectRatio: "16/9", background: "var(--stage)", borderRadius: 4 }} />
                    )}
                    <div className="stack" style={{ gap: 2, flex: 1, minWidth: 0 }}>
                      <b>
                        {c.name} {!c.enabled && <span className="muted">(off)</span>}
                      </b>
                      <span className="muted" style={{ fontSize: 13 }}>
                        {ANGLE_NAMES[c.angle] ?? c.angle}
                        {c.audioSource && ", stream audio"}
                      </span>
                      <span className={`status ${c.health?.online ? "ready" : c.health ? "failed" : ""}`} style={{ fontSize: 13 }}>
                        {c.health ? (c.health.online ? "Sending a picture" : (c.health.error ?? "No picture")) : "Not checked yet"}
                      </span>
                    </div>
                    {can.tag && (
                      <div className="row" style={{ gap: 4 }}>
                        <button className="btn small" type="button" onClick={() => setCamDialog({ fieldId: f.id, cam: c })}>
                          Edit
                        </button>
                        <button
                          className="btn small ghost danger"
                          type="button"
                          aria-label={`Remove ${c.name}`}
                          onClick={() => {
                            if (window.confirm(`Remove ${c.name}?`)) delCam.mutate(c.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </section>
        );
      })}
      {camDialog && <CameraDialog fieldId={camDialog.fieldId} cam={camDialog.cam} onClose={() => setCamDialog(null)} onSaved={refresh} />}
      <ServerDialog
        fieldId={serverDialog}
        onClose={() => {
          setServerDialog(null);
          setToken(null);
        }}
        token={token}
        onCreated={(t) => {
          setToken(t);
          refresh();
        }}
      />
    </main>
  );
}

function CameraDialog({ fieldId, cam, onClose, onSaved }: { fieldId: string; cam: CameraView | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useSession();
  const [form, setForm] = useState({
    name: cam?.name ?? "",
    angle: cam?.angle ?? "cf",
    inputUrl: cam?.inputUrl ?? "",
    audioSource: cam?.audioSource ?? false,
    enabled: cam?.enabled ?? true,
  });
  const save = useMutation({
    mutationFn: () => (cam ? api(`/api/cameras/${cam.id}`, { method: "PATCH", body: form }) : api(`/api/fields/${fieldId}/cameras`, { body: form })),
    onSuccess: () => {
      onSaved();
      onClose();
      toast(cam ? "Camera saved" : "Camera added");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open
      title={cam ? `Edit ${cam.name}` : "Add camera"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!form.name || form.inputUrl.length < 3 || save.isPending} onClick={() => save.mutate()}>
            {cam ? "Save camera" : "Add camera"}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <label className="field">
          <span>Name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Center field" />
        </label>
        <label className="field">
          <span>Angle</span>
          <select value={form.angle} onChange={(e) => setForm({ ...form, angle: e.target.value })}>
            {CAMERA_ANGLES.filter((a) => a !== "program").map((a) => (
              <option key={a} value={a}>
                {ANGLE_NAMES[a]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Camera address</span>
        <input value={form.inputUrl} onChange={(e) => setForm({ ...form, inputUrl: e.target.value })} placeholder="rtsp://…" spellCheck={false} />
      </label>
      <details>
        <summary className="muted" style={{ cursor: "pointer", fontSize: 14 }}>
          Address examples
        </summary>
        <table className="runner-table" style={{ marginTop: 8 }}>
          <tbody>
            {INPUT_HELP.map(([addr, what]) => (
              <tr key={addr}>
                <td className="code" style={{ background: "none", padding: "4px 0" }}>
                  {addr}
                </td>
                <td className="muted">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={form.audioSource} onChange={(e) => setForm({ ...form, audioSource: e.target.checked })} />
        Use this camera's microphone for the stream audio
      </label>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
        Camera is in use
      </label>
    </Dialog>
  );
}

function ServerDialog({ fieldId, token, onClose, onCreated }: { fieldId: string | null; token: string | null; onClose: () => void; onCreated: (token: string) => void }) {
  const { toast } = useSession();
  const [name, setName] = useState("Press box computer");
  const create = useMutation({
    mutationFn: () => api<{ token: string }>(`/api/fields/${fieldId}/servers`, { body: { name } }),
    onSuccess: (r) => onCreated(r.token),
    onError: (e) => toast((e as Error).message, true),
  });
  const origin = window.location.origin;
  return (
    <Dialog
      open={Boolean(fieldId)}
      title="Set up the field server"
      onClose={onClose}
      footer={
        token ? (
          <button className="btn primary" type="button" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn" type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" type="button" disabled={!name || create.isPending} onClick={() => create.mutate()}>
              Create token
            </button>
          </>
        )
      }
    >
      {!token ? (
        <>
          <p style={{ margin: 0 }}>
            The field server runs on a computer in the press box (Linux, Mac or Windows) with FFmpeg installed and the cameras connected. This creates the token it uses to sign in.
          </p>
          <label className="field">
            <span>Name for this computer</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            <b>Copy this token now.</b> It's only shown once; if it's lost, set up the field server again.
          </p>
          <div className="code">{token}</div>
          <p style={{ margin: 0 }}>On the press-box computer, with the Diamond Insights code and FFmpeg installed, run:</p>
          <div className="code">{`DIAMOND_URL=${origin} FIELD_TOKEN=${token} pnpm --filter @diamond/field-agent start`}</div>
          <button className="btn" type="button" onClick={() => void navigator.clipboard?.writeText(token).then(() => toast("Token copied"))}>
            Copy token
          </button>
        </>
      )}
    </Dialog>
  );
}

function FieldDialog({ field, onClose }: { field: FieldView | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const leagues = useQuery({ queryKey: ["leagues"], queryFn: () => api<{ leagues: { id: string }[] }>("/api/leagues") });
  const [form, setForm] = useState({ name: field?.name ?? "", address: field?.address ?? "" });
  const save = useMutation({
    mutationFn: () =>
      field
        ? api(`/api/fields/${field.id}`, { method: "PATCH", body: { name: form.name, address: form.address || null } })
        : api("/api/fields", { body: { leagueId: leagues.data!.leagues[0]!.id, name: form.name, address: form.address || null } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["fields"] });
      void qc.invalidateQueries({ queryKey: ["season"] });
      toast(field ? "Field saved" : "Field added");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open
      title={field ? `Edit ${field.name}` : "Add field"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!form.name.trim() || (!field && !leagues.data) || save.isPending} onClick={() => save.mutate()}>
            {field ? "Save field" : "Add field"}
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Riverside Park Diamond 1" autoFocus />
        </label>
        <label className="field">
          <span>Address (optional)</span>
          <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </label>
      </div>
    </Dialog>
  );
}
