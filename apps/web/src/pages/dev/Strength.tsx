/**
 * Strength: log lift maxes (weight × reps → estimated 1-rep max) and see each team's current
 * maxes and strength relative to body weight.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { LIFTS, estimateOneRepMax, liftMetricKey } from "@diamond/shared";
import { api } from "../../api";
import { Dialog } from "../../components/Dialog";
import { type DevPlayer, type DevTeam, formatDay, fullName, today } from "../../dev/types";
import { useSession } from "../../session";
import { PlayerSelect, TeamChips, useRoster } from "./common";

interface StrengthData {
  teams: DevTeam[];
  players: DevPlayer[];
  latest: { playerId: string; metric: string; value: number; date: string; detail: { weight?: number; reps?: number } | null }[];
  best: { playerId: string; metric: string; value: number }[];
  recent: { id: string; playerId: string; metric: string; value: number; date: string; detail: { weight?: number; reps?: number; note?: string } | null }[];
}

const LIFT_NAME = Object.fromEntries(LIFTS.map((l) => [liftMetricKey(l.key), l.label]));

export function StrengthPage() {
  const [teamId, setTeamId] = useState("");
  const roster = useRoster();
  const qc = useQueryClient();
  const { toast } = useSession();
  const q = useQuery({ queryKey: ["strength", teamId], queryFn: () => api<StrengthData>(`/api/strength${teamId ? `?teamId=${teamId}` : ""}`) });
  // ?log=1 (from the Development overview's shortcuts) opens the lift form straight away.
  const [params] = useSearchParams();
  const [open, setOpen] = useState(params.get("log") === "1");
  const [relativeTo, setRelativeTo] = useState<string>("lift_trap_bar_deadlift");
  const del = useMutation({
    mutationFn: (id: string) => api(`/api/dev-metrics/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["strength"] });
      toast("Entry removed");
    },
  });

  const d = q.data;
  const latest = new Map((d?.latest ?? []).map((r) => [`${r.playerId}|${r.metric}`, r]));
  const best = new Map((d?.best ?? []).map((r) => [`${r.playerId}|${r.metric}`, r.value]));
  const used = LIFTS.map((l) => liftMetricKey(l.key)).filter((k) => d?.latest.some((r) => r.metric === k));
  const rows = (d?.players ?? []).filter((p) => used.some((k) => latest.has(`${p.id}|${k}`)));
  const name = new Map((d?.players ?? []).map((p) => [p.id, p]));
  const bw = (pid: string) => latest.get(`${pid}|weight_lb`)?.value;

  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
          Lift maxes. Enter the heaviest set (weight and reps) and the estimated 1-rep max is worked out for you.
        </p>
        <div className="actions">
          <button className="btn primary" type="button" onClick={() => setOpen(true)}>
            Log a lift
          </button>
        </div>
      </div>
      <div style={{ marginBottom: 12 }}>
        <TeamChips roster={roster.data} value={teamId} onChange={setTeamId} />
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {d && !rows.length && (
        <div className="empty">
          No lifts logged{teamId ? " for this team" : ""} yet.
          <div>
            <button className="btn primary" type="button" onClick={() => setOpen(true)}>
              Log the first lift
            </button>
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Current maxes (estimated 1RM, lb)</h3>
            <label className="row" style={{ gap: 6, fontSize: 14 }}>
              Relative strength
              <select value={relativeTo} onChange={(e) => setRelativeTo(e.target.value)}>
                {used.map((k) => (
                  <option key={k} value={k}>
                    {LIFT_NAME[k]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="table-scroll">
            <table className="stats">
              <thead>
                <tr>
                  <th>Player</th>
                  <th>BW</th>
                  {used.map((k) => (
                    <th key={k}>{LIFT_NAME[k]}</th>
                  ))}
                  <th title="Chosen lift ÷ body weight">× BW</th>
                </tr>
              </thead>
              <tbody>
                {rows
                  .map((p) => ({ p, rel: (latest.get(`${p.id}|${relativeTo}`)?.value ?? 0) / (bw(p.id) ?? Number.POSITIVE_INFINITY) }))
                  .sort((a, b) => b.rel - a.rel || a.p.lastName.localeCompare(b.p.lastName))
                  .map(({ p, rel }) => (
                    <tr key={p.id}>
                      <td>
                        <Link to={`/players/${p.id}/testing`}>{fullName(p)}</Link>
                      </td>
                      <td>{bw(p.id) ?? "–"}</td>
                      {used.map((k) => {
                        const r = latest.get(`${p.id}|${k}`);
                        const b = best.get(`${p.id}|${k}`);
                        return (
                          <td key={k} title={r ? `${r.detail?.weight ?? r.value} × ${r.detail?.reps ?? 1} on ${formatDay(r.date)}${b && b > r.value ? ` · best ${b}` : ""}` : undefined}>
                            {r ? r.value : "–"}
                            {b && r && b > r.value && <small className="muted"> ({b})</small>}
                          </td>
                        );
                      })}
                      <td>{Number.isFinite(rel) && rel > 0 ? rel.toFixed(2) : "–"}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>
            The latest max for each lift; a higher best from earlier shows in brackets. Body weight comes from the most recent testing.
          </p>
        </>
      )}
      {d && d.recent.length > 0 && (
        <section className="section" style={{ marginTop: 24 }}>
          <h3>Recently logged</h3>
          <div className="table-scroll">
            <table className="stats">
              <thead>
                <tr>
                  <th>Date</th>
                  <th className="text">Player</th>
                  <th className="text">Lift</th>
                  <th>Set</th>
                  <th>Est. 1RM</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.recent.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDay(r.date, { month: "short", day: "numeric" })}</td>
                    <td className="text">{name.get(r.playerId) ? fullName(name.get(r.playerId)!) : "–"}</td>
                    <td className="text">{LIFT_NAME[r.metric]}</td>
                    <td>
                      {r.detail?.weight ?? r.value} × {r.detail?.reps ?? 1}
                    </td>
                    <td>{r.value}</td>
                    <td>
                      <button className="btn small ghost" type="button" onClick={() => del.mutate(r.id)} aria-label="Remove this entry">
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <LogLiftDialog open={open} onClose={() => setOpen(false)} teamId={teamId} />
    </>
  );
}

export function LogLiftDialog({ open, onClose, teamId, playerId, lift }: { open: boolean; onClose: () => void; teamId?: string; playerId?: string; lift?: string }) {
  const roster = useRoster();
  const qc = useQueryClient();
  const { toast } = useSession();
  const [f, setF] = useState({ playerId: playerId ?? "", date: today(), lift: lift ?? "back_squat", weight: "", reps: "1" });
  // Each time the dialog opens it starts clean (keeping the lift and date, which repeat in a session).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setF((x) => ({ ...x, playerId: playerId ?? "", lift: lift ?? x.lift, weight: "", reps: "1" }));
  }
  const weight = Number(f.weight);
  const reps = Math.max(1, Math.round(Number(f.reps) || 1));
  const est = weight > 0 ? estimateOneRepMax(weight, reps) : null;
  const save = useMutation({
    mutationFn: (andAnother: boolean) =>
      api(`/api/players/${f.playerId}/lifts`, { body: { date: f.date, lift: f.lift, weight, reps } }).then(() => andAnother),
    onSuccess: (andAnother) => {
      qc.invalidateQueries({ queryKey: ["strength"] });
      qc.invalidateQueries({ queryKey: ["development", f.playerId] });
      toast(`Saved: ${LIFTS.find((l) => l.key === f.lift)?.label} ${est} lb`);
      if (andAnother) setF({ ...f, playerId: playerId ?? "", weight: "", reps: "1" });
      else onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const ok = f.playerId && weight > 0 && !save.isPending;
  return (
    <Dialog
      open={open}
      title="Log a lift"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Close
          </button>
          {!playerId && (
            <button className="btn" type="button" disabled={!ok} onClick={() => save.mutate(true)}>
              Save and add another
            </button>
          )}
          <button className="btn primary" type="button" disabled={!ok} onClick={() => save.mutate(false)}>
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        {!playerId && (
          <label className="field">
            <span>Player</span>
            <PlayerSelect roster={roster.data} value={f.playerId} onChange={(v) => setF({ ...f, playerId: v })} filter={teamId ? (p) => p.teamId === teamId : undefined} />
          </label>
        )}
        <div className="grid-2">
          <label className="field">
            <span>Lift</span>
            <select value={f.lift} onChange={(e) => setF({ ...f, lift: e.target.value })}>
              <optgroup label="Main lifts">
                {LIFTS.filter((l) => l.core).map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Other lifts">
                {LIFTS.filter((l) => !l.core).map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <label className="field">
            <span>Date</span>
            <input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </label>
          <label className="field">
            <span>Weight (lb)</span>
            <input inputMode="decimal" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value.replace(/[^\d.]/g, "") })} />
          </label>
          <label className="field">
            <span>Reps</span>
            <input inputMode="numeric" value={f.reps} onChange={(e) => setF({ ...f, reps: e.target.value.replace(/\D/g, "") })} />
          </label>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {est ? (
            <>
              Estimated 1-rep max: <b className="num">{est} lb</b>
              {reps > 1 && " (Epley formula)"}
            </>
          ) : (
            "Enter the heaviest set."
          )}
        </p>
      </div>
    </Dialog>
  );
}
