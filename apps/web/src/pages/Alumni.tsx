/**
 * Alumni: players who've moved on from GLC and still train and test with us. They keep their
 * account, workouts, testing, lifts and TrackMan data; here staff see where they are now, their
 * latest numbers and when they last trained. Staff only.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate } from "react-router";
import { METRIC_BY_KEY, formatMetric } from "@diamond/shared";
import { api } from "../api";
import { Dialog } from "../components/Dialog";
import { formatDay, fullName } from "../dev/types";
import { useSession } from "../session";

interface Alum {
  id: string;
  firstName: string;
  lastName: string;
  gradYear: number | null;
  alumniYear: number;
  nowAt: string | null;
  positions: string[] | null;
  primaryPosition: string | null;
  throws: string | null;
  bats: string | null;
  program: string | null;
  lastActivity: string | null;
  entries: number;
  metrics: Record<string, { value: number; date: string }>;
}
interface Suggestion {
  id: string;
  firstName: string;
  lastName: string;
  gradYear: number | null;
  lastSeason: number;
}

const SHOWN = ["pitch_velo_mph", "exit_velo_mph", "sprint_60_s", "vertical_in", "lift_trap_bar_deadlift", "lift_back_squat"];

export function AlumniPage() {
  const { can, toast } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["alumni"], queryFn: () => api<{ alumni: Alum[]; suggestions: Suggestion[] }>("/api/alumni"), enabled: can.coach });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Alum | null>(null);
  const [search, setSearch] = useState("");
  const done = () => {
    qc.invalidateQueries({ queryKey: ["alumni"] });
    qc.invalidateQueries({ queryKey: ["dev-roster"] });
  };
  const unmark = useMutation({
    mutationFn: (id: string) => api(`/api/players/${id}/alumni`, { method: "PATCH", body: { alumni: false } }),
    onSuccess: () => (done(), toast("Moved back to the current players")),
  });
  if (!can.coach) return <Navigate to="/" replace />;
  const all = q.data?.alumni ?? [];
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const alumni = all.filter((a) => words.every((w) => `${a.firstName} ${a.lastName} ${a.nowAt ?? ""}`.toLowerCase().includes(w)));
  const years = [...new Set(alumni.map((a) => a.alumniYear))].sort((a, b) => b - a);
  const used = SHOWN.filter((k) => all.some((a) => a.metrics[k]));
  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Alumni</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
            Former GLC players. They keep their account, so they can log workouts, and their testing, lifts and TrackMan sessions stay on their profile. Pick “Alumni” wherever you choose a player.
          </p>
        </div>
        <div className="actions">
          <button className="btn primary" type="button" onClick={() => setAdding(true)}>
            Add alumni
          </button>
        </div>
      </div>
      {all.length > 6 && (
        <input className="alumni-search" type="search" placeholder="Search by name or school" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search alumni" />
      )}
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.data && !all.length && (
        <div className="empty">
          No alumni yet. Add former players to keep tracking their training after they move on.
          {q.data.suggestions.length > 0 && <div className="muted">{q.data.suggestions.length} players on past rosters aren't on a current team.</div>}
          <div>
            <button className="btn primary" type="button" onClick={() => setAdding(true)}>
              Add alumni
            </button>
          </div>
        </div>
      )}
      {years.map((y) => (
        <section key={y} className="section">
          <h2>
            Moved on in {y} <span className="muted">({alumni.filter((a) => a.alumniYear === y).length})</span>
          </h2>
          <div className="table-scroll">
            <table className="stats alumni-table">
              <thead>
                <tr>
                  <th className="text">Player</th>
                  <th className="text">Now at</th>
                  {used.map((k) => (
                    <th key={k} title={METRIC_BY_KEY[k]?.label}>
                      {METRIC_BY_KEY[k]?.short ?? k}
                    </th>
                  ))}
                  <th className="text">Program</th>
                  <th className="text">Last trained</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {alumni
                  .filter((a) => a.alumniYear === y)
                  .map((a) => (
                    <tr key={a.id}>
                      <td className="text">
                        <Link to={`/players/${a.id}/workouts`}>{fullName(a)}</Link>
                        <small className="muted">
                          {" "}
                          {[a.primaryPosition, a.gradYear && `’${String(a.gradYear).slice(2)}`].filter(Boolean).join(" · ")}
                        </small>
                      </td>
                      <td className="text">{a.nowAt ?? <span className="muted">–</span>}</td>
                      {used.map((k) => {
                        const m = a.metrics[k];
                        const def = METRIC_BY_KEY[k];
                        return (
                          <td key={k} title={m ? formatDay(m.date) : undefined}>
                            {m && def ? formatMetric(def, m.value) : "–"}
                          </td>
                        );
                      })}
                      <td className="text">{a.program ?? <span className="muted">–</span>}</td>
                      <td className="text">{a.lastActivity ? formatDay(a.lastActivity, { month: "short", day: "numeric", year: "numeric" }) : <span className="muted">–</span>}</td>
                      <td className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                        <button className="btn small ghost" type="button" onClick={() => setEditing(a)}>
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <AddAlumniDialog open={adding} onClose={() => setAdding(false)} suggestions={q.data?.suggestions ?? []} onDone={done} />
      {editing && (
        <EditAlumDialog
          alum={editing}
          onClose={() => setEditing(null)}
          onDone={done}
          onUnmark={() => {
            unmark.mutate(editing.id);
            setEditing(null);
          }}
        />
      )}
    </main>
  );
}

function AddAlumniDialog({ open, onClose, suggestions, onDone }: { open: boolean; onClose: () => void; suggestions: Suggestion[]; onDone: () => void }) {
  const { toast } = useSession();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Map<string, Suggestion>>(new Map());
  const [year, setYear] = useState(new Date().getFullYear());
  const found = useQuery({
    queryKey: ["player-search", search],
    queryFn: () => api<{ players: Suggestion[] }>(`/api/players?search=${encodeURIComponent(search)}`),
    enabled: search.trim().length > 1,
  });
  const save = useMutation({
    mutationFn: async () => {
      for (const id of picked.keys()) await api(`/api/players/${id}/alumni`, { method: "PATCH", body: { alumni: true, alumniYear: year } });
    },
    onSuccess: () => {
      toast(`${picked.size} added to alumni`);
      setPicked(new Map());
      onDone();
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const toggle = (p: Suggestion) =>
    setPicked((m) => {
      const n = new Map(m);
      if (n.has(p.id)) n.delete(p.id);
      else n.set(p.id, p);
      return n;
    });
  const results = search.trim().length > 1 ? (found.data?.players ?? []) : suggestions;
  return (
    <Dialog
      open={open}
      wide
      title="Add alumni"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!picked.size || save.isPending} onClick={() => save.mutate()}>
            Add {picked.size || ""} to alumni
          </button>
        </>
      }
    >
      <div className="row" style={{ gap: 12, alignItems: "end", flexWrap: "wrap" }}>
        <label className="field" style={{ flex: 1, minWidth: 220 }}>
          Find a player
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name" />
        </label>
        <label className="field" style={{ width: 150 }}>
          Moved on in
          <input type="number" min={1990} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
        </label>
      </div>
      <p className="muted">{search.trim().length > 1 ? "Search results" : "On a past roster but not on a current team"}</p>
      {!results.length && <p className="muted">{search.trim().length > 1 ? "No players match." : "Everyone from past rosters is on a current team or already an alumnus."}</p>}
      <div className="assign-grid">
        {results.map((p) => (
          <label key={p.id} className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p)} />
            {fullName(p)}
            <small className="muted">{[p.lastSeason && `last on a roster ${p.lastSeason}`, p.gradYear && `class of ${p.gradYear}`].filter(Boolean).join(" · ")}</small>
          </label>
        ))}
      </div>
    </Dialog>
  );
}

function EditAlumDialog({ alum, onClose, onDone, onUnmark }: { alum: Alum; onClose: () => void; onDone: () => void; onUnmark: () => void }) {
  const { toast } = useSession();
  const [nowAt, setNowAt] = useState(alum.nowAt ?? "");
  const [year, setYear] = useState(alum.alumniYear);
  const save = useMutation({
    mutationFn: () => api(`/api/players/${alum.id}/alumni`, { method: "PATCH", body: { alumni: true, alumniYear: year, nowAt: nowAt.trim() || null } }),
    onSuccess: () => {
      toast("Saved");
      onDone();
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open
      title={fullName(alum)}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={() => confirm(`Move ${alum.firstName} back to the current players?`) && onUnmark()}>
            Not an alumnus
          </button>
          <button className="btn primary" type="button" onClick={() => save.mutate()} disabled={save.isPending}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        Now at
        <input value={nowAt} maxLength={120} onChange={(e) => setNowAt(e.target.value)} placeholder="University of Kentucky, Blue Jays organization…" />
      </label>
      <label className="field" style={{ width: 150 }}>
        Moved on in
        <input type="number" min={1990} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} />
      </label>
    </Dialog>
  );
}
