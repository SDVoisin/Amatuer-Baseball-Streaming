/**
 * Testing events (testing days, combine, bolt test): the list, and one event's entry grid.
 * Results are typed into a players × measurements grid or pasted from a spreadsheet, and each
 * cell shows the change since that player's previous result.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  METRIC_BY_KEY,
  METRIC_CATEGORIES,
  TEST_EVENT_KINDS,
  TEST_METRICS,
  formatMetric,
  improvement,
  inRange,
  metricForHeader,
  parseMeasurement,
  splitDelimited,
} from "@diamond/shared";
import { api } from "../../api";
import { Dialog } from "../../components/Dialog";
import { type TestEventDetail, type TestEventRow, formatDay, fullName, today } from "../../dev/types";
import { useSession } from "../../session";
import { TeamChips, teamName } from "./common";

const KIND_NAMES: Record<string, string> = { testing: "Testing day", combine: "Combine", bolt: "Bolt test", other: "Other" };

export function TestingPage() {
  const nav = useNavigate();
  const { toast } = useSession();
  const q = useQuery({ queryKey: ["test-events"], queryFn: () => api<{ events: TestEventRow[] }>("/api/test-events") });
  // ?new=1 (from the Development overview's shortcuts) opens the new-event form straight away.
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.get("new") === "1");
  const [form, setForm] = useState({ name: "", date: today(), kind: "testing" as (typeof TEST_EVENT_KINDS)[number] });
  const create = useMutation({
    mutationFn: () => api<{ event: { id: string } }>("/api/test-events", { body: form }),
    onSuccess: (r) => nav(`/dev/testing/${r.event.id}`),
    onError: (e) => toast((e as Error).message, true),
  });
  const events = q.data?.events ?? [];
  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
          Testing days, the combine and bolt tests. Enter results by team or paste them from a spreadsheet.
        </p>
        <div className="actions">
          <button className="btn primary" type="button" onClick={() => setOpen(true)}>
            New test event
          </button>
        </div>
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {!q.isLoading && !events.length && (
        <div className="empty">
          No test events yet. Create one for your next testing day, or for past testing to bring in the old results.
        </div>
      )}
      {events.length > 0 && (
        <div className="table-scroll">
          <table className="stats">
            <thead>
              <tr>
                <th>Event</th>
                <th className="text">Type</th>
                <th>Date</th>
                <th>Players</th>
                <th>Results</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/dev/testing/${e.id}`}>{e.name}</Link>
                  </td>
                  <td className="text">{KIND_NAMES[e.kind] ?? e.kind}</td>
                  <td>{formatDay(e.date)}</td>
                  <td>{e.players}</td>
                  <td>{e.results}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog
        open={open}
        title="New test event"
        onClose={() => setOpen(false)}
        footer={
          <>
            <button className="btn" type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="btn primary" type="button" disabled={!form.name.trim() || create.isPending} onClick={() => create.mutate()}>
              Create event
            </button>
          </>
        }
      >
        <div className="stack">
          <label className="field">
            <span>Name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="February testing 2027" autoFocus />
          </label>
          <div className="grid-2">
            <label className="field">
              <span>Date</span>
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
            </label>
            <label className="field">
              <span>Type</span>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}>
                {TEST_EVENT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_NAMES[k]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            The usual measurements for this type are set up for you. You can change them on the next screen.
          </p>
        </div>
      </Dialog>
    </>
  );
}

type Cells = Record<string, string>; // `${playerId}|${metric}` → typed text
const cellKey = (playerId: string, metric: string) => `${playerId}|${metric}`;

export function TestEventPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast, can } = useSession();
  const q = useQuery({ queryKey: ["test-event", id], queryFn: () => api<TestEventDetail>(`/api/test-events/${id}`) });
  const [teamId, setTeamId] = useState("");
  const [edits, setEdits] = useState<Cells>({});
  const [pickOpen, setPickOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [leader, setLeader] = useState("");

  const d = q.data;
  const saved = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of d?.results ?? []) m.set(cellKey(r.playerId, r.metric), r.value);
    return m;
  }, [d]);
  const prev = useMemo(() => {
    const m = new Map<string, { value: number; date: string }>();
    for (const r of d?.previous ?? []) m.set(cellKey(r.playerId, r.metric), r);
    return m;
  }, [d]);

  const save = useMutation({
    mutationFn: (cells: { playerId: string; metric: string; value: number | null }[]) =>
      api<{ saved: number; removed: number }>(`/api/test-events/${id}/results`, { method: "PUT", body: { cells } }),
    onSuccess: (r) => {
      setEdits({});
      qc.invalidateQueries({ queryKey: ["test-event", id] });
      qc.invalidateQueries({ queryKey: ["test-events"] });
      toast(`Saved ${r.saved} result${r.saved === 1 ? "" : "s"}${r.removed ? `, cleared ${r.removed}` : ""}`);
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/test-events/${id}`, { method: "PATCH", body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["test-event", id] });
      qc.invalidateQueries({ queryKey: ["test-events"] });
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const del = useMutation({
    mutationFn: () => api(`/api/test-events/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["test-events"] });
      nav("/dev/testing");
    },
  });

  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const metrics = d.event.metrics.filter((k) => METRIC_BY_KEY[k]);
  const players = d.roster.players.filter((p) => !teamId || p.teamId === teamId);

  // What each cell shows: an unsaved edit, else the saved value.
  const shown = (pid: string, m: string) => {
    const k = cellKey(pid, m);
    if (k in edits) return edits[k]!;
    const v = saved.get(k);
    return v === undefined ? "" : String(v);
  };
  const parsed = (pid: string, m: string) => parseMeasurement(m, shown(pid, m));
  const invalid = (pid: string, m: string) => {
    const t = shown(pid, m).trim();
    if (!t) return false;
    const v = parsed(pid, m);
    return v === null || !inRange(m, v);
  };
  const dirty = Object.keys(edits).filter((k) => {
    const [pid, m] = k.split("|") as [string, string];
    const v = parseMeasurement(m, edits[k]!);
    const was = saved.get(k);
    return (v ?? null) !== (was ?? null);
  });
  const badCount = dirty.filter((k) => {
    const [pid, m] = k.split("|") as [string, string];
    return invalid(pid, m);
  }).length;

  const doSave = () => {
    const cells = dirty.map((k) => {
      const [playerId, metric] = k.split("|") as [string, string];
      return { playerId, metric, value: parseMeasurement(metric, edits[k]!) };
    });
    save.mutate(cells);
  };

  const leaderKey = leader || metrics.find((k) => METRIC_BY_KEY[k]!.category !== "body") || metrics[0] || "";
  const leaderDef = METRIC_BY_KEY[leaderKey];
  const leaderRows = leaderDef
    ? d.results
        .filter((r) => r.metric === leaderKey)
        .map((r) => ({ ...r, player: d.roster.players.find((p) => p.id === r.playerId) }))
        .filter((r) => r.player && (!teamId || r.player.teamId === teamId))
        .sort((a, b) => (leaderDef.lowerIsBetter ? a.value - b.value : b.value - a.value))
        .slice(0, 10)
    : [];

  return (
    <>
      <div className="page-head" style={{ alignItems: "center" }}>
        <div>
          <p className="muted" style={{ margin: 0 }}>
            <Link to="/dev/testing">Testing</Link> · {KIND_NAMES[d.event.kind] ?? d.event.kind}
          </p>
          <h2 style={{ margin: "2px 0 0" }}>{d.event.name}</h2>
          <p className="muted" style={{ margin: 0 }}>{formatDay(d.event.date, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</p>
        </div>
        <div className="actions" style={{ flexDirection: "row", flexWrap: "wrap" }}>
          <button className="btn" type="button" onClick={() => setEditOpen(true)}>
            Edit event
          </button>
          <button className="btn" type="button" onClick={() => setPickOpen(true)}>
            Measurements
          </button>
          <button className="btn" type="button" onClick={() => setPasteOpen(true)}>
            Paste from spreadsheet
          </button>
        </div>
      </div>

      <div className="row" style={{ marginBottom: 12, justifyContent: "space-between" }}>
        <TeamChips roster={d.roster} value={teamId} onChange={setTeamId} />
      </div>

      {!metrics.length ? (
        <div className="empty">
          Choose the measurements for this event.
          <div>
            <button className="btn primary" type="button" onClick={() => setPickOpen(true)}>
              Choose measurements
            </button>
          </div>
        </div>
      ) : !players.length ? (
        <div className="empty">No players on this team yet. Add rosters on the League page.</div>
      ) : (
        <div className="table-scroll entry-grid-wrap">
          <table className="stats entry-grid">
            <thead>
              <tr>
                <th className="sticky-col">Player</th>
                {metrics.map((m) => {
                  const def = METRIC_BY_KEY[m]!;
                  return (
                    <th key={m} title={def.label}>
                      {def.short}
                      <small>{def.unit}</small>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr key={p.id}>
                  <th scope="row" className="sticky-col">
                    <Link to={`/players/${p.id}/testing`}>{fullName(p)}</Link>
                    <small>{[p.jersey && `#${p.jersey}`, !teamId && teamName(d.roster, p.teamId)].filter(Boolean).join(" · ")}</small>
                  </th>
                  {metrics.map((m) => {
                    const def = METRIC_BY_KEY[m]!;
                    const k = cellKey(p.id, m);
                    const v = parsed(p.id, m);
                    const before = prev.get(k);
                    const change = v !== null && before ? improvement(def, before.value, v) : null;
                    const bad = invalid(p.id, m);
                    return (
                      <td key={m} className={`${k in edits && dirty.includes(k) ? "edited" : ""}${bad ? " bad" : ""}`}>
                        <input
                          aria-label={`${def.label} for ${fullName(p)}`}
                          inputMode="decimal"
                          value={shown(p.id, m)}
                          onChange={(e) => setEdits({ ...edits, [k]: e.target.value })}
                          title={bad ? `Expected ${def.min}–${def.max} ${def.unit}` : before ? `Previous: ${formatMetric(def, before.value)} on ${formatDay(before.date)}` : undefined}
                        />
                        {change !== null && Math.abs(change) >= 10 ** -def.decimals / 2 && (
                          <small className={change > 0 ? "up" : "down"}>
                            {change > 0 ? "▲" : "▼"}
                            {formatMetric(def, Math.abs(change))}
                          </small>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {can.coach && (
        <div className={`savebar${dirty.length ? " show" : ""}`} role="region" aria-label="Unsaved results">
          <span>
            {dirty.length} unsaved change{dirty.length === 1 ? "" : "s"}
            {badCount > 0 && <b className="error-text"> · {badCount} to fix (red)</b>}
          </span>
          <button className="btn" type="button" onClick={() => setEdits({})}>
            Discard
          </button>
          <button className="btn primary" type="button" disabled={!dirty.length || badCount > 0 || save.isPending} onClick={doSave}>
            Save results
          </button>
        </div>
      )}

      {d.results.length > 0 && metrics.length > 0 && (
        <section className="section" style={{ marginTop: 24 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3 style={{ margin: 0 }}>Leaders{teamId ? `: ${teamName(d.roster, teamId)}` : ""}</h3>
            <select aria-label="Measurement" value={leaderKey} onChange={(e) => setLeader(e.target.value)}>
              {metrics.map((m) => (
                <option key={m} value={m}>
                  {METRIC_BY_KEY[m]!.label}
                </option>
              ))}
            </select>
          </div>
          {leaderDef && (
            <ol className="leader-list">
              {leaderRows.map((r) => (
                <li key={r.id}>
                  <Link to={`/players/${r.playerId}/testing`}>{fullName(r.player!)}</Link>
                  <span className="muted">{teamName(d.roster, r.player!.teamId)}</span>
                  <b className="num">
                    {formatMetric(leaderDef, r.value)} <small>{leaderDef.unit}</small>
                  </b>
                </li>
              ))}
              {!leaderRows.length && <li className="muted">No results yet.</li>}
            </ol>
          )}
        </section>
      )}

      <MetricPicker
        open={pickOpen}
        selected={metrics}
        onClose={() => setPickOpen(false)}
        onSave={(next) => {
          update.mutate({ metrics: next });
          setPickOpen(false);
        }}
      />
      <PasteDialog
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        detail={d}
        onApply={(cells, newMetrics) => {
          setEdits((e) => ({ ...e, ...cells }));
          if (newMetrics.length) update.mutate({ metrics: [...metrics, ...newMetrics] });
          setPasteOpen(false);
          toast(`${Object.keys(cells).length} values added to the grid. Check them, then save.`);
        }}
      />
      <EditEventDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        event={d.event}
        onSave={(body) => {
          update.mutate(body);
          setEditOpen(false);
        }}
        onDelete={can.admin ? () => del.mutate() : undefined}
      />
    </>
  );
}

function MetricPicker({ open, selected, onClose, onSave }: { open: boolean; selected: string[]; onClose: () => void; onSave: (m: string[]) => void }) {
  const [pick, setPick] = useState<string[]>(selected);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPick(selected);
  }
  const toggle = (k: string) => setPick((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  return (
    <Dialog
      open={open}
      title="Measurements for this event"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" onClick={() => onSave(TEST_METRICS.map((d) => d.key).filter((k) => pick.includes(k)))}>
            Use these {pick.length}
          </button>
        </>
      }
    >
      <div className="stack">
        {METRIC_CATEGORIES.filter((c) => c.key !== "strength").map((c) => (
          <fieldset key={c.key} className="metric-group">
            <legend>{c.label}</legend>
            <div className="chip-row">
              {TEST_METRICS.filter((d) => d.category === c.key).map((d) => (
                <button key={d.key} type="button" className="chip" aria-pressed={pick.includes(d.key)} onClick={() => toggle(d.key)}>
                  {d.label}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Removing a measurement only hides its column; results already entered are kept.
        </p>
      </div>
    </Dialog>
  );
}

function EditEventDialog({
  open,
  onClose,
  event,
  onSave,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  event: TestEventDetail["event"];
  onSave: (b: Record<string, unknown>) => void;
  onDelete?: () => void;
}) {
  const [f, setF] = useState({ name: event.name, date: event.date, kind: event.kind, notes: event.notes ?? "" });
  const [confirm, setConfirm] = useState(false);
  return (
    <Dialog
      open={open}
      title="Edit event"
      onClose={onClose}
      footer={
        <>
          {onDelete &&
            (confirm ? (
              <button className="btn danger" type="button" onClick={onDelete} style={{ marginRight: "auto" }}>
                Delete event and its results
              </button>
            ) : (
              <button className="btn ghost" type="button" onClick={() => setConfirm(true)} style={{ marginRight: "auto" }}>
                Delete…
              </button>
            ))}
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" onClick={() => onSave({ ...f, notes: f.notes || null })}>
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Name</span>
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Date</span>
            <input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </label>
          <label className="field">
            <span>Type</span>
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {TEST_EVENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_NAMES[k]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Notes</span>
          <textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </label>
      </div>
    </Dialog>
  );
}

// ─── Paste from a spreadsheet ──────────────────────────────────────────────

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z]/g, "");


interface PastePlan {
  cells: Cells;
  columns: { header: string; metric: string | null }[];
  matched: number;
  unmatched: string[];
  outOfRange: string[];
  newMetrics: string[];
}

function planPaste(text: string, d: TestEventDetail): PastePlan | null {
  const rows = splitDelimited(text);
  if (rows.length < 2) return null;
  const header = rows[0]!;
  const lower = header.map((h) => h.toLowerCase().trim());
  const nameCol = lower.findIndex((h) => ["player", "name", "player name", "full name", "athlete"].includes(h));
  const firstCol = lower.findIndex((h) => ["first", "first name", "firstname"].includes(h));
  const lastCol = lower.findIndex((h) => ["last", "last name", "lastname", "surname"].includes(h));
  if (nameCol < 0 && (firstCol < 0 || lastCol < 0)) return null;
  const columns = header.map((h, i) => ({ header: h, metric: i === nameCol || i === firstCol || i === lastCol ? null : metricForHeader(h) }));

  const players = d.roster.players;
  const byFull = new Map<string, string[]>();
  const byLast = new Map<string, string[]>();
  for (const p of players) {
    const f = norm(p.firstName + p.lastName);
    byFull.set(f, [...(byFull.get(f) ?? []), p.id]);
    // "Last First" order too, as some sheets have it.
    const r = norm(p.lastName + p.firstName);
    byFull.set(r, [...(byFull.get(r) ?? []), p.id]);
    const l = norm(p.lastName);
    byLast.set(l, [...(byLast.get(l) ?? []), p.id]);
  }
  const cells: Cells = {};
  const unmatched: string[] = [];
  const outOfRange: string[] = [];
  let matched = 0;
  for (const row of rows.slice(1)) {
    const raw = nameCol >= 0 ? row[nameCol] ?? "" : `${row[firstCol] ?? ""} ${row[lastCol] ?? ""}`;
    const name = raw.replace(/\s+/g, " ").trim();
    if (!name) continue;
    let ids = byFull.get(norm(name));
    if (!ids?.length) {
      const parts = name.split(" ");
      ids = byLast.get(norm(parts.length > 1 ? parts.at(-1)! : name));
      if (ids && ids.length > 1) ids = undefined; // ambiguous last name
      if (!ids?.length && parts.length > 1) ids = byLast.get(norm(parts[0]!)); // "Last First" with one token each
      if (ids && ids.length > 1) ids = undefined;
    }
    const pid = ids?.[0];
    if (!pid) {
      unmatched.push(name);
      continue;
    }
    matched++;
    columns.forEach((c, i) => {
      if (!c.metric) return;
      const text = (row[i] ?? "").trim();
      if (!text) return;
      const v = parseMeasurement(c.metric, text);
      if (v === null) return;
      if (!inRange(c.metric, v)) outOfRange.push(`${name}: ${METRIC_BY_KEY[c.metric]!.label} "${text}"`);
      cells[cellKey(pid, c.metric)] = text;
    });
  }
  const newMetrics = [...new Set(columns.map((c) => c.metric).filter((m): m is string => Boolean(m) && !d.event.metrics.includes(m!)))];
  return { cells, columns, matched, unmatched, outOfRange, newMetrics };
}

function PasteDialog({ open, onClose, detail, onApply }: { open: boolean; onClose: () => void; detail: TestEventDetail; onApply: (cells: Cells, newMetrics: string[]) => void }) {
  const [text, setText] = useState("");
  const plan = useMemo(() => (text.trim() ? planPaste(text, detail) : null), [text, detail]);
  return (
    <Dialog
      open={open}
      title="Paste results from a spreadsheet"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!plan || !Object.keys(plan.cells).length} onClick={() => plan && onApply(plan.cells, plan.newMetrics)}>
            Add {plan ? Object.keys(plan.cells).length : 0} values to the grid
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Copy the rows from Excel or Google Sheets, including the header row, and paste them below. The sheet needs a <b>Player</b> (or First and Last name)
          column. Measurement columns are matched by their headers, such as "60 Yd", "Exit Velo" or "Pro Agility". Heights like 6ft2 and tosses like 16'10" are
          understood.
        </p>
        <textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Player\t60 Yd\tExit Velo\nRoen Douglas\t6.70\t103.8"} spellCheck={false} className="mono" />
        {text.trim() && !plan && <p className="error-text">Include the header row with a Player (or First and Last) column.</p>}
        {plan && (
          <div className="paste-plan">
            <p>
              <b>{plan.matched}</b> players matched
              {plan.unmatched.length > 0 && (
                <>
                  , <b className="error-text">{plan.unmatched.length} not found</b>: {plan.unmatched.slice(0, 12).join(", ")}
                  {plan.unmatched.length > 12 && "…"}
                </>
              )}
            </p>
            <p>
              Columns:{" "}
              {plan.columns
                .filter((c) => c.header)
                .map((c) => (c.metric ? `${c.header} → ${METRIC_BY_KEY[c.metric]!.label}` : `${c.header} (skipped)`))
                .join(" · ")}
            </p>
            {plan.outOfRange.length > 0 && (
              <p className="error-text">
                {plan.outOfRange.length} value{plan.outOfRange.length === 1 ? " looks" : "s look"} wrong and will show in red to fix: {plan.outOfRange.slice(0, 6).join("; ")}
                {plan.outOfRange.length > 6 && "…"}
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
