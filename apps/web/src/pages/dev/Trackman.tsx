/**
 * TrackMan sessions typed in from TrackMan's bullpen and hitting reports, with the report itself
 * (a screenshot or PDF) attached.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { TM_HIT_FIELDS, TM_PITCH_FIELDS, TM_PITCH_TYPES, type TmField, type TmHitSummary, type TmPitchRow, type TrackmanReading } from "@diamond/shared";
import { api } from "../../api";
import { PITCH_COLORS } from "../../components/DevCharts";
import { TrackmanReader } from "../../components/TrackmanReader";
import { type DevFile, type TmSession, formatDay, num, today } from "../../dev/types";
import { useSession } from "../../session";
import { PlayerSelect, TeamChips, useRoster } from "./common";

const fmt = (f: TmField, v: unknown) => (typeof v === "number" ? v.toFixed(f.decimals) : typeof v === "string" && v ? v : "–");

/** One line summary for lists: top fastball velo for a bullpen, top exit velo for hitting. */
export function sessionSummary(s: Pick<TmSession, "kind" | "pitchTypes" | "hitting">): string {
  if (s.kind === "hitting") {
    const h = s.hitting ?? {};
    return [h.evMax != null && `Max EV ${h.evMax.toFixed(1)}`, h.evAvg != null && `avg ${h.evAvg.toFixed(1)}`, h.distMax != null && `${Math.round(h.distMax)} ft`].filter(Boolean).join(" · ") || "No numbers yet";
  }
  const rows = s.pitchTypes ?? [];
  const fb = rows.find((r) => r.type === "FB") ?? rows.find((r) => r.type === "SI") ?? rows[0];
  const types = rows.map((r) => r.type).join(" ");
  return [fb && fb.veloMax != null && `${fb.type} top ${fb.veloMax.toFixed(1)}`, fb && fb.veloAvg != null && `avg ${fb.veloAvg.toFixed(1)}`, types].filter(Boolean).join(" · ") || "No numbers yet";
}

export function TrackmanPage() {
  const roster = useRoster();
  const [teamId, setTeamId] = useState("");
  const [kind, setKind] = useState<"" | "bullpen" | "hitting">("");
  const q = useQuery({
    queryKey: ["tm-sessions", teamId, kind],
    queryFn: () => api<{ sessions: (TmSession & { files: number })[] }>(`/api/tm-sessions?${new URLSearchParams({ ...(teamId && { teamId }), ...(kind && { kind }) })}`),
  });
  const sessions = q.data?.sessions ?? [];
  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
          Bullpens and hitting sessions from TrackMan. Type the numbers in from the report and attach the report itself.
        </p>
        <div className="actions" style={{ flexDirection: "row" }}>
          <Link className="btn primary" to="/dev/trackman/new?kind=bullpen">
            New bullpen
          </Link>
          <Link className="btn primary" to="/dev/trackman/new?kind=hitting">
            New hitting session
          </Link>
        </div>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="chip-row" role="group" aria-label="Session type">
          {(
            [
              ["", "All sessions"],
              ["bullpen", "Bullpens"],
              ["hitting", "Hitting"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
        <TeamChips roster={roster.data} value={teamId} onChange={setTeamId} />
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {!q.isLoading && !sessions.length && <div className="empty">No TrackMan sessions yet. Start with New bullpen or New hitting session.</div>}
      {sessions.length > 0 && (
        <div className="table-scroll">
          <table className="stats">
            <thead>
              <tr>
                <th>Date</th>
                <th className="text">Player</th>
                <th className="text">Session</th>
                <th className="text">Numbers</th>
                <th>Report</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.id}>
                  <td>{formatDay(s.date, { month: "short", day: "numeric", year: "2-digit" })}</td>
                  <td className="text">
                    <Link to={`/players/${s.playerId}/trackman`}>{s.playerName}</Link>
                  </td>
                  <td className="text">
                    <Link to={`/dev/trackman/${s.id}`}>{s.title || (s.kind === "bullpen" ? "Bullpen" : "Hitting")}</Link>
                  </td>
                  <td className="text">{sessionSummary(s)}</td>
                  <td>{s.files ? "Attached" : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

type PitchDraft = Record<string, string> & { type: string };
const blankPitch = (type: string): PitchDraft => ({ type, ...Object.fromEntries(TM_PITCH_FIELDS.map((f) => [f.key, ""])) });
const toDraft = (r: TmPitchRow): PitchDraft => ({ ...blankPitch(r.type), ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? "" : String(v)])) }) as PitchDraft;

/** The session form, for a new session (route /dev/trackman/new) or to edit one (`session`). */
export function TmSessionForm({ session, onDone }: { session?: TmSession; onDone?: () => void }) {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useSession();
  const roster = useRoster();
  const [kind, setKind] = useState<"bullpen" | "hitting">((session?.kind ?? (params.get("kind") === "hitting" ? "hitting" : "bullpen")) as "bullpen" | "hitting");
  // Fields filled from a screenshot, highlighted until someone edits them.
  const [auto, setAuto] = useState<Set<string>>(new Set());
  const unmark = (key: string) =>
    auto.has(key) &&
    setAuto((a) => {
      const n = new Set(a);
      n.delete(key);
      return n;
    });
  const [playerId, setPlayerId] = useState(session?.playerId ?? params.get("playerId") ?? "");
  const [date, setDate] = useState(session?.date ?? today());
  const [title, setTitle] = useState(session?.title ?? "");
  const [notes, setNotes] = useState(session?.notes ?? "");
  const [rows, setRows] = useState<PitchDraft[]>(session?.pitchTypes?.length ? session.pitchTypes.map(toDraft) : [blankPitch("FB")]);
  const [hit, setHit] = useState<Record<string, string>>(
    Object.fromEntries(TM_HIT_FIELDS.map((f) => [f.key, session?.hitting?.[f.key as keyof TmHitSummary] != null ? String(session.hitting[f.key as keyof TmHitSummary]) : ""])),
  );
  const [files, setFiles] = useState<File[]>([]);

  const outOfRange = (f: TmField, s: string) => {
    if (f.key === "spinAxis" || !s.trim()) return false;
    const v = num(s);
    return v === null || v < f.min || v > f.max;
  };
  const bad =
    kind === "bullpen" ? rows.some((r) => TM_PITCH_FIELDS.some((f) => outOfRange(f, r[f.key] ?? ""))) : TM_HIT_FIELDS.some((f) => outOfRange(f, hit[f.key] ?? ""));

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        playerId,
        kind,
        date,
        title: title || null,
        notes: notes || null,
        pitchTypes:
          kind === "bullpen"
            ? rows.map((r) => ({
                type: r.type,
                ...Object.fromEntries(TM_PITCH_FIELDS.map((f) => [f.key, f.key === "spinAxis" ? r[f.key]?.trim() || null : num(r[f.key] ?? "")])),
              }))
            : [],
        hitting: kind === "hitting" ? Object.fromEntries(TM_HIT_FIELDS.map((f) => [f.key, num(hit[f.key] ?? "")])) : null,
      };
      const r = session
        ? await api<{ session: TmSession }>(`/api/tm-sessions/${session.id}`, { method: "PATCH", body })
        : await api<{ session: TmSession }>("/api/tm-sessions", { body });
      for (const file of files) await uploadReport(r.session.id, file);
      return r.session;
    },
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ["tm-sessions"] });
      qc.invalidateQueries({ queryKey: ["tm-session", s.id] });
      qc.invalidateQueries({ queryKey: ["development", s.playerId] });
      toast(session ? "Session saved" : "Session added");
      if (onDone) onDone();
      else nav(`/dev/trackman/${s.id}`);
    },
    onError: (e) => toast((e as Error).message, true),
  });

  const fromScreenshot = (r: TrackmanReading, file: File) => {
    if (session && r.kind !== kind) {
      toast(`That's a ${r.kind === "bullpen" ? "bullpen" : "hitting"} report, and this session is ${kind === "bullpen" ? "a bullpen" : "hitting"}.`, true);
      return;
    }
    setKind(r.kind);
    const marks = new Set<string>();
    if (r.kind === "bullpen") {
      const drafts = r.pitchTypes.map(toDraft);
      drafts.forEach((d, i) => TM_PITCH_FIELDS.forEach((f) => d[f.key] && marks.add(`p${i}:${f.key}`)));
      setRows(drafts);
    } else {
      const next = { ...hit };
      for (const f of TM_HIT_FIELDS) {
        const v = r.hitting[f.key as keyof TmHitSummary];
        if (v != null) {
          next[f.key] = String(v);
          marks.add(`h:${f.key}`);
        }
      }
      setHit(next);
    }
    setAuto(marks);
    // The screenshot is the report: attach it to the session.
    setFiles((fs) => (fs.some((x) => x.name === file.name && x.size === file.size) ? fs : [...fs, file]));
  };

  const usedTypes = rows.map((r) => r.type);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!session && (
        <p className="muted" style={{ margin: 0 }}>
          <Link to="/dev/trackman">TrackMan</Link> · New {kind === "bullpen" ? "bullpen" : "hitting session"}
        </p>
      )}
      <TrackmanReader onRead={fromScreenshot} />
      <div className="grid-3">
        <label className="field">
          <span>Player</span>
          <PlayerSelect roster={roster.data} value={playerId} onChange={setPlayerId} />
        </label>
        <label className="field">
          <span>Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="field">
          <span>Title (optional)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === "bullpen" ? "Bullpen, 35 pitches" : "Cage BP"} />
        </label>
      </div>

      {kind === "bullpen" ? (
        <section>
          <h3 style={{ marginBottom: 6 }}>Pitch types</h3>
          <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
            One row per pitch type, from the report's summary table. Leave anything the report doesn't show blank. Spin axis in degrees or as the clock tilt (1:15).
          </p>
          <div className="pitch-cards">
            {rows.map((r, i) => (
              <fieldset key={i} className="pitch-card" style={{ borderTopColor: PITCH_COLORS[r.type] ?? "#7a7f87" }}>
                <legend className="sr-only">{r.type}</legend>
                <div className="pitch-card-head">
                  <select aria-label="Pitch type" value={r.type} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))}>
                    {TM_PITCH_TYPES.map((t) => (
                      <option key={t.key} value={t.key} disabled={t.key !== r.type && usedTypes.includes(t.key)}>
                        {t.key} · {t.label}
                      </option>
                    ))}
                  </select>
                  <button className="btn small ghost" type="button" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </div>
                <div className="pitch-fields">
                  {TM_PITCH_FIELDS.map((f) => (
                    <label key={f.key} className={`field${outOfRange(f, r[f.key] ?? "") ? " bad" : ""}${auto.has(`p${i}:${f.key}`) ? " auto" : ""}`}>
                      <span>
                        {f.short}
                        {f.unit && <small> {f.unit}</small>}
                      </span>
                      <input
                        aria-label={`${r.type} ${f.label}`}
                        inputMode={f.key === "spinAxis" ? "text" : "decimal"}
                        value={r[f.key] ?? ""}
                        onChange={(e) => {
                          unmark(`p${i}:${f.key}`);
                          setRows(rows.map((x, j) => (j === i ? { ...x, [f.key]: e.target.value } : x)));
                        }}
                        title={f.key === "spinAxis" ? "Degrees (TrackMan's 2D spin axis) or clock tilt, e.g. 1:15" : `${f.label} (${f.min} to ${f.max} ${f.unit})`}
                      />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <button
            className="btn"
            type="button"
            style={{ marginTop: 8 }}
            disabled={rows.length >= TM_PITCH_TYPES.length}
            onClick={() => setRows([...rows, blankPitch(TM_PITCH_TYPES.find((t) => !usedTypes.includes(t.key))!.key)])}
          >
            Add a pitch type
          </button>
        </section>
      ) : (
        <section>
          <h3 style={{ marginBottom: 6 }}>Session numbers</h3>
          <div className="grid-4">
            {TM_HIT_FIELDS.map((f) => (
              <label key={f.key} className={`field${outOfRange(f, hit[f.key] ?? "") ? " bad" : ""}${auto.has(`h:${f.key}`) ? " auto" : ""}`}>
                <span>
                  {f.label}
                  {f.unit && ` (${f.unit})`}
                </span>
                <input
                  inputMode="decimal"
                  value={hit[f.key] ?? ""}
                  onChange={(e) => {
                    unmark(`h:${f.key}`);
                    setHit({ ...hit, [f.key]: e.target.value });
                  }}
                />
              </label>
            ))}
          </div>
        </section>
      )}

      <label className="field">
        <span>Notes</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What you worked on, cues, how it felt…" />
      </label>
      <label className="field">
        <span>Attach the TrackMan report (screenshot or PDF)</span>
        <input type="file" accept="image/*,application/pdf" multiple onChange={(e) => setFiles((fs) => [...fs, ...(e.target.files ?? [])])} />
      </label>
      {files.length > 0 && (
        <ul className="attach-list" aria-label="Files to attach">
          {files.map((f, i) => (
            <li key={`${f.name}${i}`}>
              {f.name}
              <button className="btn small ghost" type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Don't attach ${f.name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {bad && <p className="error-text">A number in red is outside the usual range. Check it against the report.</p>}
      <div className="row">
        <button className="btn primary" type="submit" disabled={!playerId || save.isPending}>
          {save.isPending ? "Saving…" : session ? "Save session" : "Add session"}
        </button>
        {onDone && (
          <button className="btn" type="button" onClick={onDone}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

async function uploadReport(sessionId: string, file: File) {
  await api(`/api/tm-sessions/${sessionId}/files?filename=${encodeURIComponent(file.name)}`, {
    method: "POST",
    raw: file,
    headers: { "content-type": "application/octet-stream" },
  });
}

export function TmSessionPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useSession();
  const [editing, setEditing] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const q = useQuery({
    queryKey: ["tm-session", id],
    queryFn: () => api<{ session: TmSession; files: DevFile[]; videos: { id: string; title: string }[] }>(`/api/tm-sessions/${id}`),
  });
  const del = useMutation({
    mutationFn: () => api(`/api/tm-sessions/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tm-sessions"] });
      nav("/dev/trackman");
    },
  });
  const attach = useMutation({
    mutationFn: async (files: File[]) => {
      for (const f of files) await uploadReport(id, f);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tm-session", id] });
      toast("Report attached");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const detach = useMutation({
    mutationFn: (fileId: string) => api(`/api/dev-files/${fileId}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tm-session", id] }),
  });
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const { session: s, files } = q.data;
  if (editing) return <TmSessionForm session={s} onDone={() => setEditing(false)} />;
  const pitchCols = TM_PITCH_FIELDS.filter((f) => s.pitchTypes.some((r) => r[f.key as keyof TmPitchRow] != null));
  return (
    <>
      <div className="page-head" style={{ alignItems: "center" }}>
        <div>
          <p className="muted" style={{ margin: 0 }}>
            <Link to="/dev/trackman">TrackMan</Link> · {s.kind === "bullpen" ? "Bullpen" : "Hitting session"}
          </p>
          <h2 style={{ margin: "2px 0 0" }}>
            <Link to={`/players/${s.playerId}/trackman`}>{s.playerName}</Link>
            {s.title ? `: ${s.title}` : ""}
          </h2>
          <p className="muted" style={{ margin: 0 }}>{formatDay(s.date, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</p>
        </div>
        <div className="actions" style={{ flexDirection: "row" }}>
          <button className="btn" type="button" onClick={() => setEditing(true)}>
            Edit
          </button>
          {confirmDel ? (
            <button className="btn danger" type="button" onClick={() => del.mutate()}>
              Delete for good
            </button>
          ) : (
            <button className="btn ghost" type="button" onClick={() => setConfirmDel(true)}>
              Delete…
            </button>
          )}
        </div>
      </div>

      {s.kind === "bullpen" ? (
        s.pitchTypes.length ? (
          <div className="table-scroll">
            <table className="stats">
              <thead>
                <tr>
                  <th>Pitch</th>
                  {pitchCols.map((f) => (
                    <th key={f.key} title={f.label}>
                      {f.short}
                      {f.unit && <small> {f.unit}</small>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {s.pitchTypes.map((r) => (
                  <tr key={r.type}>
                    <td>
                      <span className="pitch-dot" style={{ background: PITCH_COLORS[r.type] ?? "#7a7f87" }} aria-hidden="true" />
                      <b>{r.type}</b> <span className="muted">{TM_PITCH_TYPES.find((t) => t.key === r.type)?.label}</span>
                    </td>
                    {pitchCols.map((f) => (
                      <td key={f.key}>{fmt(f, r[f.key as keyof TmPitchRow])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No pitch types entered.</div>
        )
      ) : (
        <div className="stat-tiles">
          {TM_HIT_FIELDS.filter((f) => s.hitting?.[f.key as keyof TmHitSummary] != null).map((f) => (
            <div key={f.key} className="tile">
              <b className="num">{fmt(f, s.hitting?.[f.key as keyof TmHitSummary])}</b>
              <span>
                {f.label}
                {f.unit && f.unit !== "%" ? ` (${f.unit})` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      {s.notes && (
        <section className="section" style={{ marginTop: 20 }}>
          <h3>Notes</h3>
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{s.notes}</p>
        </section>
      )}

      <section className="section" style={{ marginTop: 20 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3 style={{ margin: 0 }}>TrackMan report</h3>
          <button className="btn" type="button" onClick={() => fileRef.current?.click()} disabled={attach.isPending}>
            {attach.isPending ? "Attaching…" : "Attach a screenshot or PDF"}
          </button>
          <input ref={fileRef} type="file" hidden accept="image/*,application/pdf" multiple onChange={(e) => e.target.files && attach.mutate([...e.target.files])} />
        </div>
        {!files.length && <p className="muted">No report attached.</p>}
        <div className="report-files">
          {files.map((f) => (
            <figure key={f.id}>
              {f.contentType.startsWith("image/") && f.contentType !== "image/heic" ? (
                <a href={f.url} target="_blank" rel="noreferrer">
                  <img src={f.url} alt={`TrackMan report: ${f.filename}`} loading="lazy" />
                </a>
              ) : (
                <a className="file-card" href={f.url} target="_blank" rel="noreferrer">
                  {f.filename}
                </a>
              )}
              <figcaption>
                {f.filename}{" "}
                <button className="btn small ghost" type="button" onClick={() => detach.mutate(f.id)}>
                  Remove
                </button>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>
    </>
  );
}
