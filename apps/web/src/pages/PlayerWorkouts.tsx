/**
 * A player's workouts: the program they're on, week by week, with each exercise's prescription,
 * the weight they used and an RPE (the green scale above each exercise), and how long and hard
 * the whole workout was. Below, their weekly load and how each lift has moved.
 *
 * The player logs here on their phone; staff can log or correct for them; parents can follow.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  type ProgramBlock,
  type ProgramDay,
  type ProgramExercise,
  matchLift,
  parsePrescription,
  sessionLoad,
  targetWeight,
  volumeLoad,
  weekStart,
} from "@diamond/shared";
import { api } from "../api";
import { type Series, TrendChart } from "../components/DevCharts";
import { type LogRow, type PlayerProgram, type ProgramListItem, type ProgramProgress, RpePicker, type SessionRow, WeekBars, lb, mondayOf } from "../dev/program";
import { formatDay, today } from "../dev/types";
import { useSession } from "../session";

const usePlayerProgram = (playerId: string) => useQuery({ queryKey: ["player-program", playerId], queryFn: () => api<PlayerProgram>(`/api/players/${playerId}/program`) });

export function PlayerWorkouts({ playerId }: { playerId: string }) {
  const q = usePlayerProgram(playerId);
  const { can } = useSession();
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const d = q.data;
  if (!d.assignment || !d.program) {
    return (
      <>
        <div className="empty">
          {can.coach ? "Not on a program yet." : "Your coaches haven't put you on a program yet. When they do, your workouts show up here."}
          {can.coach && <AssignInline playerId={playerId} />}
        </div>
        <Progress playerId={playerId} />
      </>
    );
  }
  return (
    <>
      <Workout playerId={playerId} d={d as Loaded} />
      <Progress playerId={playerId} />
    </>
  );
}

function AssignInline({ playerId, current }: { playerId: string; current?: { programId: string; startDate: string } }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const programs = useQuery({ queryKey: ["programs"], queryFn: () => api<{ programs: ProgramListItem[] }>("/api/programs") });
  const [programId, setProgramId] = useState(current?.programId ?? "");
  const [start, setStart] = useState(current?.startDate ?? mondayOf());
  const list = (programs.data?.programs ?? []).filter((p) => !p.archived);
  const done = () => {
    qc.invalidateQueries({ queryKey: ["player-program", playerId] });
    qc.invalidateQueries({ queryKey: ["program-load"] });
    qc.invalidateQueries({ queryKey: ["programs"] });
  };
  const assign = useMutation({
    mutationFn: () => api(`/api/programs/${programId}/assignments`, { method: "PUT", body: { playerIds: [playerId], startDate: start } }),
    onSuccess: () => (done(), toast("Program assigned")),
    onError: (e) => toast((e as Error).message, true),
  });
  const unassign = useMutation({ mutationFn: () => api(`/api/players/${playerId}/program`, { method: "DELETE" }), onSuccess: () => (done(), toast("Taken off the program")) });
  if (programs.data && !list.length)
    return (
      <p>
        <Link to="/dev/program">Import or build a program</Link> first.
      </p>
    );
  return (
    <div className="row assign-inline">
      <label className="field">
        Program
        <select value={programId} onChange={(e) => setProgramId(e.target.value)}>
          <option value="">Choose…</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Week 1 starts
        <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <button className="btn primary" type="button" disabled={!programId || assign.isPending} onClick={() => assign.mutate()}>
        {current ? "Save" : "Assign"}
      </button>
      {current && (
        <button className="btn ghost" type="button" onClick={() => confirm("Take this player off their program? What they've logged stays.") && unassign.mutate()}>
          Take off program
        </button>
      )}
    </div>
  );
}

interface Cell {
  weight: string;
  sets: string;
  reps: string;
  rpe: number | null;
  done: boolean;
  note: string;
}
const cellOf = (l: LogRow | undefined): Cell => ({
  weight: l?.weight != null ? String(l.weight) : "",
  sets: l?.sets != null ? String(l.sets) : "",
  reps: l?.reps != null ? String(l.reps) : "",
  rpe: l?.rpe ?? null,
  done: l?.done ?? false,
  note: l?.note ?? "",
});
const numOrNull = (s: string) => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s));

type Loaded = Required<PlayerProgram> & { assignment: NonNullable<PlayerProgram["assignment"]> };

function Workout({ playerId, d }: { playerId: string; d: Loaded }) {
  const { can } = useSession();
  const blocks = d.program.blocks;
  // Every week of the program in order, to step through.
  const weeks = useMemo(() => blocks.flatMap((b, bi) => Array.from({ length: b.weeks }, (_, w) => ({ bi, week: w + 1 }))), [blocks]);
  const here = d.position.status === "before" ? 0 : weeks.findIndex((x) => x.bi === d.position.blockIndex && x.week === d.position.week);
  const logs = useMemo(() => new Map(d.logs.map((l) => [`${l.exerciseId}:${l.week}`, l])), [d.logs]);
  const sessions = useMemo(() => new Map(d.sessions.map((x) => [`${x.dayId}:${x.week}`, x])), [d.sessions]);
  const dayDone = (day: ProgramDay, week: number) => sessions.has(`${day.id}:${week}`) || (day.exercises.length > 0 && day.exercises.every((e) => logs.has(`${e.id}:${week}`)));
  // Open on the first day of the week not logged yet; after that the day stays where the player put it.
  const firstOpen = (i: number) => {
    const w = weeks[i];
    const b = w ? blocks[w.bi] : undefined;
    return (b?.days.find((x) => !dayDone(x, w!.week)) ?? b?.days[0])?.id ?? null;
  };
  const [ix, setIxState] = useState(Math.max(0, here));
  const [dayId, setDayId] = useState<string | null>(() => firstOpen(Math.max(0, here)));
  const setIx = (i: number) => {
    setIxState(i);
    setDayId(firstOpen(i));
  };
  const sel = weeks[Math.min(ix, weeks.length - 1)];
  const block = sel ? blocks[sel.bi] : undefined;
  if (!block || !sel) return <div className="empty">This program has no weeks yet.</div>;
  const day = block.days.find((x) => x.id === dayId) ?? block.days[0];
  const start = weekStart(blocks, d.assignment.startDate, sel.bi, sel.week);
  const isNow = ix === here && d.position.status === "on";
  return (
    <section className="workout">
      <div className="workout-head">
        <div>
          <h2 style={{ margin: 0 }}>{d.program.name}</h2>
          <p className="muted" style={{ margin: "2px 0 0" }}>
            {d.position.status === "before"
              ? `Starts ${formatDay(d.assignment.startDate)}`
              : d.position.status === "after"
                ? "Program finished: keep logging, or ask your coach for the next one"
                : `Started ${formatDay(d.assignment.startDate)}`}
          </p>
        </div>
        <div className="week-step" role="group" aria-label="Week">
          <button type="button" className="icon-btn" aria-label="Previous week" disabled={ix === 0} onClick={() => setIx(ix - 1)}>
            ‹
          </button>
          <div className="week-step-label">
            <b>{block.name}</b>
            <span>
              Week {sel.week} of {block.weeks}
            </span>
            <small>{isNow ? "This week" : `Week of ${formatDay(start, { month: "short", day: "numeric" })}`}</small>
          </div>
          <button type="button" className="icon-btn" aria-label="Next week" disabled={ix >= weeks.length - 1} onClick={() => setIx(ix + 1)}>
            ›
          </button>
        </div>
      </div>
      {can.coach && (
        <details className="staff-tools">
          <summary className="muted">Change program or start date</summary>
          <AssignInline playerId={playerId} current={d.assignment} />
        </details>
      )}
      {!d.canLog && <p className="notice">You can follow along here; the player logs their own workouts.</p>}

      <div className="day-tabs" role="tablist" aria-label="Training days">
        {block.days.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={x.id === day?.id} className={x.kind} onClick={() => setDayId(x.id)}>
            {dayDone(x, sel.week) && <span className="tick" aria-label="logged">✓</span>}
            {x.title}
          </button>
        ))}
      </div>

      {d.program.warmup.length > 0 && (
        <details className="warmup">
          <summary>
            <b>Movement prep</b> <span className="muted">before you train</span>
          </summary>
          <div className="warmup-sections">
            {d.program.warmup.map((s, i) => (
              <div key={i}>
                <h4>{s.title}</h4>
                <ul className="warmup-list">
                  {s.items.map((it, j) => (
                    <li key={j}>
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
          </div>
        </details>
      )}

      {day && (
        <DayLog
          key={`${day.id}:${sel.week}`}
          playerId={playerId}
          block={block}
          day={day}
          dayIndex={block.days.indexOf(day)}
          week={sel.week}
          weekStartDate={start}
          logs={logs}
          session={sessions.get(`${day.id}:${sel.week}`)}
          maxes={d.maxes}
          canLog={d.canLog}
        />
      )}
      {d.program.notes && (
        <details className="program-notes">
          <summary>
            <b>Notes from your coaches</b>
          </summary>
          <div className="prose">{d.program.notes}</div>
        </details>
      )}
    </section>
  );
}

function DayLog({
  playerId,
  block,
  day,
  dayIndex,
  week,
  weekStartDate,
  logs,
  session,
  maxes,
  canLog,
}: {
  playerId: string;
  block: ProgramBlock;
  day: ProgramDay;
  dayIndex: number;
  week: number;
  weekStartDate: string;
  logs: Map<string, LogRow>;
  session: SessionRow | undefined;
  maxes: Record<string, number>;
  canLog: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useSession();
  // The day it happened: today when logging this week, otherwise a day in that week.
  const t = today();
  const end = new Date(`${weekStartDate}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const date = t >= weekStartDate && t <= end.toISOString().slice(0, 10) ? t : (() => {
    const x = new Date(`${weekStartDate}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + Math.min(dayIndex, 6));
    return x.toISOString().slice(0, 10);
  })();
  const [cells, setCells] = useState<Record<string, Cell>>(() => Object.fromEntries(day.exercises.map((e) => [e.id, cellOf(logs.get(`${e.id}:${week}`))])));
  const [saved, setSaved] = useState<Record<string, "saving" | "saved" | "error">>({});
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["player-program", playerId] });
    qc.invalidateQueries({ queryKey: ["program-progress", playerId] });
    qc.invalidateQueries({ queryKey: ["program-load"] });
  };
  const saveLog = useMutation({
    mutationFn: ({ ex, c }: { ex: ProgramExercise; c: Cell }) =>
      api(`/api/players/${playerId}/program/logs`, {
        method: "PUT",
        body: {
          logs: [
            {
              exerciseId: ex.id,
              blockId: block.id,
              week,
              date,
              weight: ex.track === "weight" ? numOrNull(c.weight) : null,
              sets: c.sets ? Math.round(Number(c.sets)) : null,
              reps: numOrNull(c.reps),
              rpe: c.rpe,
              done: ex.track === "done" ? c.done : c.done || numOrNull(c.weight) != null || c.rpe != null,
              note: c.note || undefined,
            },
          ],
        },
      }),
    onMutate: ({ ex }) => setSaved((s) => ({ ...s, [ex.id]: "saving" })),
    onSuccess: (_r, { ex }) => {
      setSaved((s) => ({ ...s, [ex.id]: "saved" }));
      refresh();
    },
    onError: (e, { ex }) => {
      setSaved((s) => ({ ...s, [ex.id]: "error" }));
      toast((e as Error).message, true);
    },
  });
  const update = (ex: ProgramExercise, patch: Partial<Cell>, persist: boolean) => {
    const c = { ...cells[ex.id]!, ...patch };
    setCells((s) => ({ ...s, [ex.id]: c }));
    if (persist) saveLog.mutate({ ex, c });
  };

  const [minutes, setMinutes] = useState(session?.minutes != null ? String(session.minutes) : "");
  const [sRpe, setSRpe] = useState<number | null>(session?.rpe ?? null);
  const [notes, setNotes] = useState(session?.notes ?? "");
  const saveSession = useMutation({
    mutationFn: (s: { minutes: string; rpe: number | null; notes: string }) =>
      api<{ load?: number }>(`/api/players/${playerId}/program/sessions`, {
        method: "PUT",
        body: { dayId: day.id, blockId: block.id, week, date, minutes: numOrNull(s.minutes) != null ? Math.round(Number(s.minutes)) : null, rpe: s.rpe, notes: s.notes || undefined },
      }),
    onSuccess: () => refresh(),
    onError: (e) => toast((e as Error).message, true),
  });
  const totalVolume = day.exercises.reduce((n, e) => n + (e.track === "weight" ? (volumeLoad(e.sets[week - 1] ?? "", { weight: numOrNull(cells[e.id]!.weight), sets: numOrNull(cells[e.id]!.sets), reps: numOrNull(cells[e.id]!.reps) }) ?? 0) : 0), 0);
  const load = sessionLoad({ rpe: sRpe, minutes: numOrNull(minutes) });

  return (
    <div className="day-log">
      <div className="ex-list">
        {day.exercises.map((ex) => {
          const c = cells[ex.id]!;
          const rx = ex.sets[week - 1] ?? "";
          const p = parsePrescription(rx);
          const lift = matchLift(ex.name);
          const target = targetWeight(rx, lift ? maxes[lift] : null);
          const vol = ex.track === "weight" ? volumeLoad(rx, { weight: numOrNull(c.weight), sets: numOrNull(c.sets), reps: numOrNull(c.reps) }) : null;
          const st = saved[ex.id];
          const logged = logs.has(`${ex.id}:${week}`) || st === "saved";
          return (
            <article key={ex.id} className={`ex-card${logged ? " logged" : ""}`}>
              <RpePicker id={`rpe-${ex.id}`} value={c.rpe} disabled={!canLog} onChange={(v) => update(ex, { rpe: v }, true)} />
              <div className="ex-main">
                <div className="ex-name">
                  {ex.label && <span className="ex-label">{ex.label}</span>}
                  <h3>{ex.name}</h3>
                  {ex.link && (
                    <a className="ex-video" href={ex.link} target="_blank" rel="noreferrer" aria-label={`Watch ${ex.name}`}>
                      Video
                    </a>
                  )}
                </div>
                <div className="ex-rx">
                  <span className="rx">{rx || <span className="muted">No sets this week</span>}</span>
                  {target != null && (
                    <span className="target" title={`${p.pct}% of the ${maxes[lift!]} lb max on record`}>
                      ≈ {target} lb
                    </span>
                  )}
                  {p.rir && <span className="muted">leave {p.rir} reps in the tank</span>}
                </div>
                {ex.notes && <p className="ex-notes-text">{ex.notes}</p>}
              </div>
              <div className="ex-inputs">
                {ex.track === "weight" ? (
                  <label className="field weight-field">
                    Weight used <small>lb</small>
                    <input
                      inputMode="decimal"
                      value={c.weight}
                      disabled={!canLog}
                      placeholder={target != null ? String(target) : ""}
                      onChange={(e) => update(ex, { weight: e.target.value.replace(/[^\d.]/g, "") }, false)}
                      onBlur={() => (numOrNull(c.weight) ?? null) !== (logs.get(`${ex.id}:${week}`)?.weight ?? null) && saveLog.mutate({ ex, c })}
                      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    />
                  </label>
                ) : (
                  <label className="done-toggle">
                    <input type="checkbox" checked={c.done} disabled={!canLog} onChange={(e) => update(ex, { done: e.target.checked }, true)} />
                    Done
                  </label>
                )}
                <details className="ex-more">
                  <summary>Did something different?</summary>
                  <div className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
                    <label className="field">
                      Sets
                      <input inputMode="numeric" value={c.sets} placeholder={p.sets != null ? String(p.sets) : ""} disabled={!canLog} onChange={(e) => update(ex, { sets: e.target.value.replace(/\D/g, "") }, false)} onBlur={() => saveLog.mutate({ ex, c })} />
                    </label>
                    <label className="field">
                      Reps
                      <input inputMode="decimal" value={c.reps} placeholder={p.reps != null ? String(p.reps) : ""} disabled={!canLog} onChange={(e) => update(ex, { reps: e.target.value.replace(/[^\d.]/g, "") }, false)} onBlur={() => saveLog.mutate({ ex, c })} />
                    </label>
                  </div>
                  <label className="field">
                    Note
                    <input value={c.note} maxLength={300} disabled={!canLog} placeholder="Felt a pinch, swapped for…" onChange={(e) => update(ex, { note: e.target.value }, false)} onBlur={() => saveLog.mutate({ ex, c })} />
                  </label>
                </details>
                <span className="ex-status" aria-live="polite">
                  {vol != null && <span>{lb(vol)} lb volume</span>}
                  {st === "saving" && <span className="muted">Saving…</span>}
                  {st === "saved" && <span className="ok-text">Saved</span>}
                  {st === "error" && <span className="error-text">Not saved</span>}
                </span>
              </div>
            </article>
          );
        })}
      </div>

      <article className="session-card">
        <h3>Whole workout</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          About 30 minutes after you finish: how hard was the whole session, and how long did it take?
        </p>
        <RpePicker
          id={`srpe-${day.id}`}
          label="Session RPE"
          value={sRpe}
          disabled={!canLog}
          onChange={(v) => {
            setSRpe(v);
            saveSession.mutate({ minutes, rpe: v, notes });
          }}
        />
        <div className="row" style={{ gap: 12, alignItems: "end", flexWrap: "wrap" }}>
          <label className="field" style={{ width: 140 }}>
            Minutes
            <input inputMode="numeric" value={minutes} disabled={!canLog} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} onBlur={() => saveSession.mutate({ minutes, rpe: sRpe, notes })} />
          </label>
          <label className="field" style={{ flex: 1, minWidth: 200 }}>
            Notes
            <input value={notes} maxLength={1000} disabled={!canLog} placeholder="Energy, soreness, anything your coach should know" onChange={(e) => setNotes(e.target.value)} onBlur={() => saveSession.mutate({ minutes, rpe: sRpe, notes })} />
          </label>
        </div>
        <div className="session-totals">
          <div>
            <span className="num">{load != null ? lb(load) : "–"}</span>
            <small>Session load (RPE × min)</small>
          </div>
          <div>
            <span className="num">{totalVolume ? lb(totalVolume) : "–"}</span>
            <small>Volume (lb)</small>
          </div>
          {saveSession.isSuccess && <span className="ok-text">Saved</span>}
        </div>
      </article>
    </div>
  );
}

// ─── Progress ─────────────────────────────────────────────────────────────────

const COLORS = ["#17171a", "#d31729", "#1f6fd1", "#2e9d4f", "#e07b00", "#6b4f8a"];

function Progress({ playerId }: { playerId: string }) {
  const q = useQuery({ queryKey: ["program-progress", playerId], queryFn: () => api<ProgramProgress>(`/api/players/${playerId}/program/progress`) });
  const [pick, setPick] = useState<string | null>(null);
  const data = q.data;
  const shown = data?.exercises.find((e) => e.name === pick) ?? data?.exercises.find((e) => e.points.length > 1) ?? data?.exercises[0];
  useEffect(() => setPick(null), [playerId]);
  if (!data || (!data.weeks.length && !data.exercises.length)) return null;
  const series: Series[] = shown
    ? [
        { label: "Weight used", color: COLORS[0]!, points: shown.points.map((p) => ({ date: p.date, value: p.weight, note: `${p.prescription}${p.rpe != null ? ` · RPE ${p.rpe}` : ""}` })) },
        ...(shown.points.some((p) => p.e1rm) ? [{ label: "Estimated max", color: COLORS[1]!, points: shown.points.filter((p) => p.e1rm).map((p) => ({ date: p.date, value: p.e1rm! })) }] : []),
      ]
    : [];
  const last = data.weeks[data.weeks.length - 1];
  return (
    <section className="section">
      <h2>Training load and progress</h2>
      <div className="stat-tiles">
        <div className="tile">
          <span className="num">{data.totals.sessions}</span>
          <small>Workouts logged</small>
        </div>
        <div className="tile">
          <span className="num">{lb(data.totals.volume)}</span>
          <small>Total volume (lb)</small>
        </div>
        <div className="tile">
          <span className="num">{lb(data.totals.sessionLoad)}</span>
          <small>Total session load</small>
        </div>
        <div className="tile">
          <span className="num">{data.totals.avgExerciseRpe ?? "–"}</span>
          <small>Average exercise RPE</small>
        </div>
        {last?.acwr != null && (
          <div className={`tile${last.flag === "spike" ? " hot" : ""}`}>
            <span className="num">{last.acwr}</span>
            <small>{last.flag === "spike" ? "Load jumped vs last 4 weeks" : "This week vs last 4 weeks"}</small>
          </div>
        )}
      </div>
      {data.weeks.length > 0 && (
        <div className="grid-2" style={{ marginTop: 12 }}>
          <WeekBars weeks={data.weeks as never} value={(w) => w.sessionLoad as number} unit="RPE × min" label="Session load" flag={(w) => w.flag === "spike"} />
          <WeekBars weeks={data.weeks as never} value={(w) => w.volume as number} unit="lb" label="Volume load" />
        </div>
      )}
      {data.exercises.length > 0 && shown && (
        <div style={{ marginTop: 16 }}>
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <h3 style={{ margin: 0 }}>Lift progress</h3>
            <select value={shown.name} onChange={(e) => setPick(e.target.value)} aria-label="Exercise">
              {data.exercises.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name} ({e.points.length})
                </option>
              ))}
            </select>
          </div>
          <TrendChart series={series} unit="lb" decimals={0} label={`${shown.name}: weight used`} />
          <div className="table-scroll">
            <table className="stats">
              <thead>
                <tr>
                  <th className="text">Date</th>
                  <th className="text">Sets × reps</th>
                  <th>Weight</th>
                  <th>RPE</th>
                  <th>Est. max</th>
                  <th>Volume</th>
                </tr>
              </thead>
              <tbody>
                {[...shown.points].reverse().map((p, i) => (
                  <tr key={i}>
                    <td className="text">{formatDay(p.date)}</td>
                    <td className="text">{p.prescription}</td>
                    <td>{p.weight}</td>
                    <td>{p.rpe != null ? <span className="rpe-chip">{p.rpe}</span> : "–"}</td>
                    <td>{p.e1rm ?? "–"}</td>
                    <td>{p.volume ? lb(p.volume) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="progress-list">
            {data.exercises
              .filter((e) => e.points.length > 1)
              .slice(0, 12)
              .map((e) => (
                <button key={e.name} type="button" className="progress-item" aria-pressed={e.name === shown.name} onClick={() => setPick(e.name)}>
                  <span>{e.name}</span>
                  <span className={e.change > 0 ? "up" : e.change < 0 ? "down" : "muted"}>
                    {e.first} → {e.last} lb {e.change > 0 ? `(+${e.change})` : e.change < 0 ? `(${e.change})` : ""}
                  </span>
                </button>
              ))}
          </div>
        </div>
      )}
    </section>
  );
}
