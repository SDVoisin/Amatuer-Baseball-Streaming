/**
 * Development → Program: this week's training load across players, the programs, importing the
 * program workbook, and the program editor (blocks, days, exercises, a prescription per week)
 * with assigning players.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type ProgramBlock, type ProgramBody, type ProgramDay, type ProgramExercise, newProgramId } from "@diamond/shared";
import { api } from "../../api";
import { Dialog } from "../../components/Dialog";
import { type LoadRow, type ProgramDetail, type ProgramListItem, WeekBars, lb, mondayOf } from "../../dev/program";
import { formatDay, fullName } from "../../dev/types";
import { useSession } from "../../session";
import { TeamChips, teamName, useRoster } from "./common";

// ─── Overview: load and programs ──────────────────────────────────────────────

export function ProgramsPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useSession();
  const roster = useRoster();
  const [teamId, setTeamId] = useState("");
  const [week, setWeek] = useState(mondayOf());
  const programs = useQuery({ queryKey: ["programs"], queryFn: () => api<{ programs: ProgramListItem[] }>("/api/programs") });
  const load = useQuery({ queryKey: ["program-load", week], queryFn: () => api<{ week: string; rows: LoadRow[] }>(`/api/dev/program-load?week=${week}`) });
  const fileRef = useRef<HTMLInputElement>(null);
  const importer = useMutation({
    mutationFn: (file: File) =>
      api<{ id: string; summary: { blocks: number; days: number; exercises: number; emptyBlocks: number; library: number; warmup: number } }>(
        `/api/programs/import?filename=${encodeURIComponent(file.name)}`,
        { raw: file, headers: { "content-type": "application/octet-stream" } },
      ),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["programs"] });
      qc.invalidateQueries({ queryKey: ["exercise-library"] });
      const s = r.summary;
      toast(`Imported ${s.blocks} block${s.blocks === 1 ? "" : "s"}, ${s.days} days and ${s.exercises} exercises; ${s.library} exercises in the library`);
      nav(`/dev/program/${r.id}`);
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const create = useMutation({
    mutationFn: () => api<{ id: string }>("/api/programs", { body: { name: "New program", blocks: [blankBlock(1)] } }),
    onSuccess: (r) => nav(`/dev/program/${r.id}`),
  });

  const players = new Map((roster.data?.players ?? []).map((p) => [p.id, p]));
  const rows = (load.data?.rows ?? [])
    .filter((r) => players.has(r.playerId))
    .filter((r) => (teamId ? players.get(r.playerId)!.teamId === teamId : true))
    .sort((a, b) => Number(Boolean(b.flag === "spike")) - Number(Boolean(a.flag === "spike")) || players.get(a.playerId)!.lastName.localeCompare(players.get(b.playerId)!.lastName));
  const thisWeek = week === mondayOf();
  const shiftWeek = (n: number) => {
    const d = new Date(`${week}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n * 7);
    setWeek(d.toISOString().slice(0, 10));
  };
  const list = (programs.data?.programs ?? []).filter((p) => !p.archived);
  const archived = (programs.data?.programs ?? []).filter((p) => p.archived);

  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 680 }}>
          Training programs and the load they put on players. Players log the weight and an RPE for each exercise, and how long and how hard the whole workout was.
        </p>
        <div className="actions">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importer.mutate(f);
              e.target.value = "";
            }}
          />
          <button className="btn" type="button" onClick={() => fileRef.current?.click()} disabled={importer.isPending}>
            {importer.isPending ? "Importing…" : "Import program workbook"}
          </button>
          <button className="btn primary" type="button" onClick={() => create.mutate()} disabled={create.isPending}>
            New program
          </button>
        </div>
      </div>

      <section className="section">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0 }}>{thisWeek ? "This week" : `Week of ${formatDay(week)}`}</h2>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small ghost" type="button" onClick={() => shiftWeek(-1)} aria-label="Previous week">
              ‹ Earlier
            </button>
            {!thisWeek && (
              <button className="btn small ghost" type="button" onClick={() => setWeek(mondayOf())}>
                This week
              </button>
            )}
            <button className="btn small ghost" type="button" onClick={() => shiftWeek(1)} disabled={thisWeek} aria-label="Next week">
              Later ›
            </button>
          </div>
        </div>
        <div style={{ margin: "8px 0 12px" }}>
          <TeamChips roster={roster.data} value={teamId} onChange={setTeamId} />
        </div>
        {load.isLoading && <p className="muted">Loading…</p>}
        {load.error && <p className="error-text">{(load.error as Error).message}</p>}
        {load.data && !rows.length && (
          <div className="empty">{list.length ? "Nobody is on a program yet. Open a program and assign players to it." : "Import the program workbook or start a new program, then assign players to it."}</div>
        )}
        {rows.length > 0 && (
          <div className="table-scroll">
            <table className="stats load-table">
              <thead>
                <tr>
                  <th>Player</th>
                  <th className="text">Program</th>
                  <th title="Training days logged this week, of the days in the block">Days</th>
                  <th>Min</th>
                  <th title="Session RPE × minutes, added up">Load</th>
                  <th title="Average session RPE">sRPE</th>
                  <th title="Average RPE of logged exercises">Ex RPE</th>
                  <th title="Sets × reps × weight (lb)">Volume</th>
                  <th title="This week's load ÷ the last four weeks' average. Over 1.5 is a jump worth a look.">Ratio</th>
                  <th className="text">Last workout</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const p = players.get(r.playerId)!;
                  return (
                    <tr key={r.playerId}>
                      <td>
                        <Link to={`/players/${p.id}/workouts`}>{fullName(p)}</Link>
                        {!teamId && <small className="muted"> {teamName(roster.data, p.teamId)}</small>}
                      </td>
                      <td className="text">
                        <Link to={`/dev/program/${r.program.id}`}>{r.program.name}</Link>
                        <small className="muted">
                          {" "}
                          {r.position.status === "before" ? "starts later" : r.position.status === "after" ? "finished" : `${r.position.block ?? ""} wk ${r.position.week}`}
                        </small>
                      </td>
                      <td>
                        {r.sessions}
                        <small className="muted">/{r.planned}</small>
                      </td>
                      <td>{r.minutes || "–"}</td>
                      <td>{r.sessionLoad ? lb(r.sessionLoad) : "–"}</td>
                      <td>{r.avgRpe ?? "–"}</td>
                      <td>{r.avgExerciseRpe != null ? <span className="rpe-chip">{r.avgExerciseRpe}</span> : "–"}</td>
                      <td>{r.volume ? lb(r.volume) : "–"}</td>
                      <td>
                        {r.acwr ?? "–"}
                        {r.flag === "spike" && <span className="pill bad" style={{ marginLeft: 6 }}>jump</span>}
                        {r.flag === "low" && <span className="pill" style={{ marginLeft: 6 }}>low</span>}
                      </td>
                      <td className="text">{r.lastWorkout ? formatDay(r.lastWorkout, { month: "short", day: "numeric" }) : "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 1 && (
          <div className="grid-2" style={{ marginTop: 16 }}>
            <WeekBars weeks={sumTrend(rows)} value={(w) => w.sessionLoad as number} unit="RPE × min" label="Team session load" />
            <WeekBars weeks={sumTrend(rows)} value={(w) => w.volume as number} unit="lb" label="Team volume load" />
          </div>
        )}
      </section>

      <section className="section">
        <h2>Programs</h2>
        {programs.data && !list.length && <div className="empty">No programs yet.</div>}
        <div className="program-cards">
          {list.map((p) => (
            <Link key={p.id} to={`/dev/program/${p.id}`} className="program-card">
              <span className="program-card-name">{p.name}</span>
              <span className="muted">
                {p.blocks} block{p.blocks === 1 ? "" : "s"} · {p.weeks} weeks · {p.exercises} exercises
              </span>
              <span>
                <b>{p.players}</b> player{p.players === 1 ? "" : "s"}
              </span>
            </Link>
          ))}
        </div>
        {archived.length > 0 && (
          <details style={{ marginTop: 12 }}>
            <summary className="muted">Archived ({archived.length})</summary>
            <ul>
              {archived.map((p) => (
                <li key={p.id}>
                  <Link to={`/dev/program/${p.id}`}>{p.name}</Link>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}

function sumTrend(rows: LoadRow[]) {
  const m = new Map<string, { week: string; sessionLoad: number; volume: number }>();
  for (const r of rows)
    for (const w of r.trend) {
      const x = m.get(w.week) ?? { week: w.week, sessionLoad: 0, volume: 0 };
      x.sessionLoad += w.sessionLoad;
      x.volume += w.volume;
      m.set(w.week, x);
    }
  return [...m.values()].sort((a, b) => a.week.localeCompare(b.week));
}

// ─── Editor ───────────────────────────────────────────────────────────────────

const blankExercise = (weeks: number): ProgramExercise => ({ id: newProgramId(), label: "", name: "", sets: Array(weeks).fill(""), track: "weight" });
const blankDay = (weeks: number, n: number): ProgramDay => ({ id: newProgramId(), title: `Day ${n}`, kind: "lift", exercises: [blankExercise(weeks)] });
const blankBlock = (n: number): ProgramBlock => ({ id: newProgramId(), name: `Block ${n}`, weeks: 4, days: [blankDay(4, 1)] });
/** A new block laid out like an earlier one: same days and exercises, prescriptions left to fill in. */
const copyBlock = (b: ProgramBlock, n: number, keepSets: boolean): ProgramBlock => ({
  id: newProgramId(),
  name: `Block ${n}`,
  weeks: b.weeks,
  days: b.days.map((d) => ({ ...d, id: newProgramId(), exercises: d.exercises.map((e) => ({ ...e, id: newProgramId(), sets: keepSets ? [...e.sets] : Array(b.weeks).fill("") })) })),
});
const move = <T,>(xs: T[], i: number, by: number) => {
  const j = i + by;
  if (j < 0 || j >= xs.length) return xs;
  const out = [...xs];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
};

interface LibraryItem {
  id: string;
  name: string;
  category: string;
  link: string | null;
  notes: string | null;
  defaultSets: string | null;
}

export function ProgramEditor() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useSession();
  const q = useQuery({ queryKey: ["program", id], queryFn: () => api<ProgramDetail>(`/api/programs/${id}`) });
  const library = useQuery({ queryKey: ["exercise-library"], queryFn: () => api<{ exercises: LibraryItem[] }>("/api/exercise-library"), staleTime: 300_000 });
  const libByName = useMemo(() => new Map((library.data?.exercises ?? []).map((e) => [e.name.toLowerCase(), e])), [library.data]);
  const [draft, setDraft] = useState<ProgramBody | null>(null);
  const [dirty, setDirty] = useState(false);
  const [blockIx, setBlockIx] = useState(0);
  const [assignOpen, setAssignOpen] = useState(false);
  const [addBlockOpen, setAddBlockOpen] = useState(false);

  useEffect(() => {
    if (q.data && !dirty) setDraft(q.data.program);
  }, [q.data, dirty]);
  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const save = useMutation({
    mutationFn: (body: ProgramBody) => api(`/api/programs/${id}`, { method: "PUT", body }),
    onSuccess: () => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["program", id] });
      qc.invalidateQueries({ queryKey: ["programs"] });
      qc.invalidateQueries({ queryKey: ["exercise-library"] });
      toast("Program saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api(`/api/programs/${id}`, { method: "PATCH", body: { archived } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["program", id] });
      qc.invalidateQueries({ queryKey: ["programs"] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/programs/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["programs"] });
      nav("/dev/program");
    },
    onError: (e) => toast((e as Error).message, true),
  });

  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data || !draft) return <p className="muted">Loading…</p>;
  const d = q.data;

  const edit = (fn: (p: ProgramBody) => ProgramBody) => {
    setDraft((p) => (p ? fn(p) : p));
    setDirty(true);
  };
  const block = draft.blocks[Math.min(blockIx, draft.blocks.length - 1)];
  const setBlock = (fn: (b: ProgramBlock) => ProgramBlock) => edit((p) => ({ ...p, blocks: p.blocks.map((b) => (b.id === block!.id ? fn(b) : b)) }));
  const setDay = (dayId: string, fn: (d: ProgramDay) => ProgramDay) => setBlock((b) => ({ ...b, days: b.days.map((x) => (x.id === dayId ? fn(x) : x)) }));
  const setExercise = (dayId: string, exId: string, fn: (e: ProgramExercise) => ProgramExercise) =>
    setDay(dayId, (x) => ({ ...x, exercises: x.exercises.map((e) => (e.id === exId ? fn(e) : e)) }));
  const setWeeks = (weeks: number) =>
    setBlock((b) => ({ ...b, weeks, days: b.days.map((x) => ({ ...x, exercises: x.exercises.map((e) => ({ ...e, sets: Array.from({ length: weeks }, (_, i) => e.sets[i] ?? e.sets[e.sets.length - 1] ?? "") })) })) }));
  const submit = () => {
    // Rows left completely blank are dropped; a row with sets but no exercise name needs one.
    const clean: ProgramBody = {
      ...draft,
      blocks: draft.blocks.map((b) => ({ ...b, days: b.days.map((x) => ({ ...x, exercises: x.exercises.filter((e) => e.name.trim() || e.sets.some((v) => v.trim()) || e.notes) })) })),
    };
    if (!clean.name.trim()) return toast("Give the program a name", true);
    const unnamed = clean.blocks.flatMap((b) => b.days.filter((x) => x.exercises.some((e) => !e.name.trim())).map((x) => `${b.name}, ${x.title || "a day"}`));
    if (unnamed.length) return toast(`An exercise in ${unnamed[0]} has sets but no name`, true);
    if (clean.blocks.some((b) => !b.name.trim())) return toast("Every block needs a name", true);
    setDraft(clean);
    save.mutate(clean);
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link to="/dev/program">Program</Link>
        <span className="muted">/ {draft.name || "Untitled"}</span>
        {d.program.archived && <span className="pill">Archived</span>}
      </div>
      <div className="grid-2">
        <label className="field">
          Program name
          <input value={draft.name} maxLength={120} onChange={(e) => edit((p) => ({ ...p, name: e.target.value }))} />
        </label>
        <label className="field">
          Description (optional)
          <input value={draft.description ?? ""} maxLength={2000} placeholder="Who it's for, the goal of the off-season…" onChange={(e) => edit((p) => ({ ...p, description: e.target.value }))} />
        </label>
      </div>

      <section className="section panel assign-panel">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <div>
            <h3 style={{ margin: 0 }}>Players on this program</h3>
            <p className="muted" style={{ margin: "2px 0 0" }}>
              {d.assigned.length ? `${d.assigned.length} player${d.assigned.length === 1 ? "" : "s"}. They see it under Workouts and log it themselves.` : "Nobody yet."}
            </p>
          </div>
          <button className="btn primary" type="button" onClick={() => setAssignOpen(true)}>
            Assign players
          </button>
        </div>
        {d.assigned.length > 0 && (
          <div className="chip-row" style={{ marginTop: 8 }}>
            {d.assigned.map((a) => (
              <Link key={a.playerId} className="chip" to={`/players/${a.playerId}/workouts`} title={`Started ${formatDay(a.startDate)}`}>
                {a.firstName} {a.lastName}
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="block-tabs" role="tablist" aria-label="Blocks">
        {draft.blocks.map((b, i) => (
          <button key={b.id} type="button" role="tab" aria-selected={b.id === block?.id} onClick={() => setBlockIx(i)}>
            {b.name}
            <small>{b.days.reduce((n, x) => n + x.exercises.length, 0)} ex</small>
          </button>
        ))}
        <button type="button" className="add" onClick={() => setAddBlockOpen(true)} disabled={draft.blocks.length >= 30}>
          + Add block
        </button>
      </div>

      {block && (
        <div className="block-editor">
          <div className="row block-settings">
            <label className="field">
              Block name
              <input value={block.name} maxLength={60} onChange={(e) => setBlock((b) => ({ ...b, name: e.target.value }))} />
            </label>
            <label className="field" style={{ width: 110 }}>
              Weeks
              <select value={block.weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <div className="row" style={{ gap: 6, alignSelf: "end" }}>
              <button className="btn small ghost" type="button" disabled={blockIx === 0} onClick={() => (edit((p) => ({ ...p, blocks: move(p.blocks, blockIx, -1) })), setBlockIx(blockIx - 1))}>
                Move earlier
              </button>
              <button className="btn small ghost" type="button" disabled={blockIx >= draft.blocks.length - 1} onClick={() => (edit((p) => ({ ...p, blocks: move(p.blocks, blockIx, 1) })), setBlockIx(blockIx + 1))}>
                Move later
              </button>
              <button
                className="btn small danger"
                type="button"
                onClick={() => {
                  if (!confirm(`Remove ${block.name}? Anything players logged in it stays in their history.`)) return;
                  edit((p) => ({ ...p, blocks: p.blocks.filter((b) => b.id !== block.id) }));
                  setBlockIx(Math.max(0, blockIx - 1));
                }}
              >
                Remove block
              </button>
            </div>
          </div>

          {block.days.map((day, di) => (
            <article key={day.id} className={`day-card ${day.kind}`}>
              <div className="day-head">
                <input className="day-title" aria-label="Day title" value={day.title} maxLength={120} placeholder="MONDAY: Lower 1 Strength" onChange={(e) => setDay(day.id, (x) => ({ ...x, title: e.target.value }))} />
                <select aria-label="Kind of day" value={day.kind} onChange={(e) => setDay(day.id, (x) => ({ ...x, kind: e.target.value as ProgramDay["kind"] }))}>
                  <option value="lift">Lift</option>
                  <option value="speed">Speed and conditioning</option>
                </select>
                <span className="row" style={{ gap: 4 }}>
                  <button className="icon-btn" type="button" aria-label="Move day up" disabled={di === 0} onClick={() => setBlock((b) => ({ ...b, days: move(b.days, di, -1) }))}>
                    ↑
                  </button>
                  <button className="icon-btn" type="button" aria-label="Move day down" disabled={di === block.days.length - 1} onClick={() => setBlock((b) => ({ ...b, days: move(b.days, di, 1) }))}>
                    ↓
                  </button>
                  <button
                    className="btn small ghost"
                    type="button"
                    onClick={() => confirm(`Remove ${day.title || "this day"}?`) && setBlock((b) => ({ ...b, days: b.days.filter((x) => x.id !== day.id) }))}
                  >
                    Remove day
                  </button>
                </span>
              </div>
              <div className="table-scroll">
                <table className="ex-table">
                  <thead>
                    <tr>
                      <th style={{ width: 56 }}>Order</th>
                      <th>Exercise</th>
                      {Array.from({ length: block.weeks }, (_, w) => (
                        <th key={w} style={{ width: 112 }}>
                          Week {w + 1}
                        </th>
                      ))}
                      <th style={{ width: 104 }} title="What players log besides RPE: the weight used, or just that it's done">Players log</th>
                      <th style={{ width: 84 }} aria-label="Order and remove" />
                    </tr>
                  </thead>
                  <tbody>
                    {day.exercises.map((ex, ei) => (
                      <Fragment key={ex.id}>
                        <tr>
                          <td>
                            <input aria-label="Order" value={ex.label} maxLength={12} placeholder="" onChange={(e) => setExercise(day.id, ex.id, (x) => ({ ...x, label: e.target.value }))} />
                          </td>
                          <td>
                            <input
                              aria-label="Exercise"
                              list="exercise-library"
                              value={ex.name}
                              maxLength={120}
                              placeholder="Start typing: Trap Bar Deadlift…"
                              onChange={(e) => {
                                const name = e.target.value;
                                const known = libByName.get(name.toLowerCase());
                                setExercise(day.id, ex.id, (x) => ({ ...x, name, link: x.link || known?.link || undefined, notes: x.notes || known?.notes || undefined }));
                              }}
                            />
                          </td>
                          {Array.from({ length: block.weeks }, (_, w) => (
                            <td key={w}>
                              <input
                                aria-label={`Week ${w + 1}`}
                                value={ex.sets[w] ?? ""}
                                maxLength={60}
                                placeholder={w > 0 && ex.sets[w - 1] ? `${ex.sets[w - 1]} (Tab)` : "sets x reps"}
                                onChange={(e) =>
                                  setExercise(day.id, ex.id, (x) => {
                                    const sets = Array.from({ length: block.weeks }, (_, i) => x.sets[i] ?? "");
                                    sets[w] = e.target.value;
                                    return { ...x, sets };
                                  })
                                }
                                onKeyDown={(e) => {
                                  // Tab out of an empty week to repeat the week before.
                                  if (e.key === "Tab" && !e.shiftKey && !ex.sets[w] && w > 0 && ex.sets[w - 1]) {
                                    setExercise(day.id, ex.id, (x) => {
                                      const sets = [...x.sets];
                                      sets[w] = x.sets[w - 1]!;
                                      return { ...x, sets };
                                    });
                                  }
                                }}
                              />
                            </td>
                          ))}
                          <td>
                            <select aria-label="What players log" value={ex.track} onChange={(e) => setExercise(day.id, ex.id, (x) => ({ ...x, track: e.target.value as ProgramExercise["track"] }))}>
                              <option value="weight">Weight</option>
                              <option value="done">Tick off</option>
                            </select>
                          </td>
                          <td className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
                            <button className="icon-btn" type="button" aria-label="Move up" disabled={ei === 0} onClick={() => setDay(day.id, (x) => ({ ...x, exercises: move(x.exercises, ei, -1) }))}>
                              ↑
                            </button>
                            <button className="icon-btn" type="button" aria-label="Move down" disabled={ei === day.exercises.length - 1} onClick={() => setDay(day.id, (x) => ({ ...x, exercises: move(x.exercises, ei, 1) }))}>
                              ↓
                            </button>
                            <button className="icon-btn" type="button" aria-label={`Remove ${ex.name || "exercise"}`} onClick={() => setDay(day.id, (x) => ({ ...x, exercises: x.exercises.filter((e) => e.id !== ex.id) }))}>
                              ×
                            </button>
                          </td>
                        </tr>
                        <tr className="ex-notes">
                          <td />
                          <td colSpan={block.weeks + 3}>
                            <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                              <input aria-label="Coaching notes" value={ex.notes ?? ""} maxLength={1000} placeholder="Coaching notes players see" onChange={(e) => setExercise(day.id, ex.id, (x) => ({ ...x, notes: e.target.value || undefined }))} />
                              <input aria-label="Video link" style={{ maxWidth: 260 }} value={ex.link ?? ""} maxLength={500} placeholder="Video link" onChange={(e) => setExercise(day.id, ex.id, (x) => ({ ...x, link: e.target.value || undefined }))} />
                              {ex.link && /^https?:\/\//.test(ex.link) && (
                                <a href={ex.link} target="_blank" rel="noreferrer" className="muted" style={{ whiteSpace: "nowrap" }}>
                                  Watch
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              <button className="btn small" type="button" onClick={() => setDay(day.id, (x) => ({ ...x, exercises: [...x.exercises, blankExercise(block.weeks)] }))} disabled={day.exercises.length >= 40}>
                + Add exercise
              </button>
            </article>
          ))}
          <button className="btn" type="button" onClick={() => setBlock((b) => ({ ...b, days: [...b.days, blankDay(b.weeks, b.days.length + 1)] }))} disabled={block.days.length >= 14}>
            + Add a training day
          </button>
        </div>
      )}
      {!draft.blocks.length && (
        <div className="empty">
          No blocks yet.
          <div>
            <button className="btn primary" type="button" onClick={() => edit((p) => ({ ...p, blocks: [blankBlock(1)] }))}>
              Add the first block
            </button>
          </div>
        </div>
      )}
      <datalist id="exercise-library">
        {(library.data?.exercises ?? []).map((e) => (
          <option key={e.id} value={e.name} />
        ))}
      </datalist>

      <section className="section">
        <details>
          <summary>
            <b>Warm-up and notes for players</b>{" "}
            <span className="muted">
              {draft.warmup.reduce((n, s) => n + s.items.length, 0)} warm-up exercises{draft.notes ? " · notes" : ""}
            </span>
          </summary>
          <label className="field" style={{ marginTop: 12 }}>
            Notes players see with every workout (weight selection, rest, what to do if something hurts)
            <textarea rows={8} maxLength={8000} value={draft.notes ?? ""} onChange={(e) => edit((p) => ({ ...p, notes: e.target.value || undefined }))} />
          </label>
          {draft.warmup.map((s, si) => (
            <div key={si} style={{ marginTop: 12 }}>
              <h4 style={{ margin: "0 0 4px" }}>{s.title}</h4>
              <ul className="warmup-list">
                {s.items.map((it, ii) => (
                  <li key={ii}>
                    {it.link ? (
                      <a href={it.link} target="_blank" rel="noreferrer">
                        {it.name}
                      </a>
                    ) : (
                      it.name
                    )}{" "}
                    <span className="muted">{it.sets}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      </section>

      <div className="row" style={{ justifyContent: "space-between", marginTop: 24, flexWrap: "wrap", gap: 8 }}>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn ghost" type="button" onClick={() => archive.mutate(!d.program.archived)}>
            {d.program.archived ? "Bring back from archive" : "Archive program"}
          </button>
          {d.logged === 0 && (
            <button className="btn ghost danger" type="button" onClick={() => confirm(`Delete ${d.program.name}? This can't be undone.`) && remove.mutate()}>
              Delete program
            </button>
          )}
        </div>
      </div>

      {dirty && (
        <div className="savebar show" role="region" aria-label="Unsaved changes">
          <span>Unsaved changes</span>
          <button className="btn ghost" type="button" onClick={() => (setDirty(false), setDraft(d.program))}>
            Discard
          </button>
          <button className="btn primary" type="button" onClick={submit} disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save program"}
          </button>
        </div>
      )}

      <AddBlockDialog
        open={addBlockOpen}
        blocks={draft.blocks}
        onClose={() => setAddBlockOpen(false)}
        onAdd={(b) => {
          edit((p) => ({ ...p, blocks: [...p.blocks, b] }));
          setBlockIx(draft.blocks.length);
          setAddBlockOpen(false);
        }}
      />
      <AssignDialog open={assignOpen} onClose={() => setAssignOpen(false)} programId={id} assigned={d.assigned.map((a) => a.playerId)} />
    </>
  );
}

function AddBlockDialog({ open, blocks, onClose, onAdd }: { open: boolean; blocks: ProgramBlock[]; onClose: () => void; onAdd: (b: ProgramBlock) => void }) {
  const [from, setFrom] = useState("");
  const [keepSets, setKeepSets] = useState(false);
  const n = blocks.length + 1;
  const source = blocks.find((b) => b.id === from) ?? blocks[blocks.length - 1];
  return (
    <Dialog
      open={open}
      title={`Add Block ${n}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" type="button" onClick={() => onAdd(blankBlock(n))}>
            Start empty
          </button>
          {source && (
            <button className="btn primary" type="button" onClick={() => onAdd(copyBlock(source, n, keepSets))}>
              Copy {source.name}
            </button>
          )}
        </>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        Copying an earlier block keeps its training days and exercises, so you only change what's new.
      </p>
      {blocks.length > 0 && (
        <>
          <label className="field">
            Copy from
            <select value={source?.id ?? ""} onChange={(e) => setFrom(e.target.value)}>
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={keepSets} onChange={(e) => setKeepSets(e.target.checked)} />
            Keep the sets and reps too
          </label>
        </>
      )}
    </Dialog>
  );
}

function AssignDialog({ open, onClose, programId, assigned }: { open: boolean; onClose: () => void; programId: string; assigned: string[] }) {
  const roster = useRoster();
  const qc = useQueryClient();
  const { toast } = useSession();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [start, setStart] = useState(mondayOf());
  useEffect(() => {
    if (open) setPicked(new Set());
  }, [open]);
  const assign = useMutation({
    mutationFn: () => api(`/api/programs/${programId}/assignments`, { method: "PUT", body: { playerIds: [...picked], startDate: start } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["program", programId] });
      qc.invalidateQueries({ queryKey: ["programs"] });
      qc.invalidateQueries({ queryKey: ["program-load"] });
      toast(`${picked.size} player${picked.size === 1 ? "" : "s"} assigned`);
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const toggle = (ids: string[], on: boolean) =>
    setPicked((s) => {
      const n = new Set(s);
      for (const i of ids) if (on) n.add(i);
      else n.delete(i);
      return n;
    });
  const r = roster.data;
  return (
    <Dialog
      open={open}
      wide
      title="Assign players"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!picked.size || assign.isPending} onClick={() => assign.mutate()}>
            Assign {picked.size || ""} player{picked.size === 1 ? "" : "s"}
          </button>
        </>
      }
    >
      <label className="field" style={{ maxWidth: 240 }}>
        Week 1 starts
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
      </label>
      <p className="muted" style={{ marginTop: 4 }}>
        A player is on one program at a time; assigning moves them here from any other. What they've logged stays in their history.
      </p>
      {(r?.teams ?? []).map((t) => {
        const ps = (r?.players ?? []).filter((p) => p.teamId === t.id);
        const all = ps.every((p) => picked.has(p.id));
        return (
          <fieldset key={t.id} className="assign-team">
            <legend>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={all && ps.length > 0} onChange={(e) => toggle(ps.map((p) => p.id), e.target.checked)} />
                <b>{t.name}</b> <span className="muted">({ps.length})</span>
              </label>
            </legend>
            <div className="assign-grid">
              {ps.map((p) => (
                <label key={p.id} className="row" style={{ gap: 6 }}>
                  <input type="checkbox" checked={picked.has(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} />
                  {fullName(p)}
                  {assigned.includes(p.id) && <small className="muted">on it</small>}
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
    </Dialog>
  );
}
