/**
 * Alumni: players who've moved on from GLC and still train and test with us. Staff create an
 * alumnus in one step (with a login if they give an email), then track them like any player:
 * testing numbers and lifts, TrackMan, video and workouts. Former players already in the system
 * can be moved here from past rosters. Staff only.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link, Navigate } from "react-router";
import { METRIC_BY_KEY, formatMetric } from "@diamond/shared";
import { api } from "../api";
import { Dialog } from "../components/Dialog";
import { formatDay, fullName } from "../dev/types";
import { useSession } from "../session";
import { LinkDialog, LinkShare, type WelcomeLink } from "./People";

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
  account: { email: string; status: "active" | "invited" | "off"; lastLoginAt: string | null } | null;
}
interface Suggestion {
  id: string;
  firstName: string;
  lastName: string;
  gradYear: number | null;
  lastSeason?: number;
}
type Account = { email: string; link: WelcomeLink };

const SHOWN = ["pitch_velo_mph", "exit_velo_mph", "sprint_60_s", "vertical_in", "lift_trap_bar_deadlift", "lift_back_squat"];

/** Where staff go to track an alumnus. */
function TrackLinks({ id }: { id: string }) {
  return (
    <span className="track-links">
      <Link to={`/players/${id}/testing`}>Numbers</Link>
      <Link to={`/players/${id}/trackman`}>TrackMan</Link>
      <Link to={`/players/${id}/video`}>Video</Link>
      <Link to={`/players/${id}/workouts`}>Workouts</Link>
    </span>
  );
}

export function AlumniPage() {
  const { can, toast } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["alumni"], queryFn: () => api<{ alumni: Alum[]; suggestions: Suggestion[] }>("/api/alumni"), enabled: can.coach });
  const [creating, setCreating] = useState(false);
  const [fromRosters, setFromRosters] = useState(false);
  const [editing, setEditing] = useState<Alum | null>(null);
  const [loginFor, setLoginFor] = useState<Alum | null>(null);
  const [created, setCreated] = useState<{ id: string; name: string; account: Account | null } | null>(null);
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
            Former GLC players who still train and test with us. Add one, give them a login if you like, and track their numbers, TrackMan, video and workouts like any player.
          </p>
        </div>
        <div className="actions">
          <button className="btn" type="button" onClick={() => setFromRosters(true)}>
            From past rosters
          </button>
          <button className="btn primary" type="button" onClick={() => setCreating(true)}>
            Add an alumnus
          </button>
        </div>
      </div>
      {all.length > 6 && (
        <input className="alumni-search" type="search" placeholder="Search by name or school" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search alumni" />
      )}
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.error && <p className="error-text">{(q.error as Error).message}</p>}
      {q.data && !all.length && (
        <div className="empty">
          No alumni yet. Add a former player to keep tracking their training after they move on.
          <div>
            <button className="btn primary" type="button" onClick={() => setCreating(true)}>
              Add an alumnus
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
                  <th className="text">Last trained</th>
                  <th className="text">Login</th>
                  <th className="text">Track</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {alumni
                  .filter((a) => a.alumniYear === y)
                  .map((a) => (
                    <tr key={a.id}>
                      <td className="text">
                        <Link to={`/players/${a.id}`}>{fullName(a)}</Link>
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
                      <td className="text">{a.lastActivity ? formatDay(a.lastActivity, { month: "short", day: "numeric", year: "numeric" }) : <span className="muted">–</span>}</td>
                      <td className="text">
                        <button className="btn small ghost" type="button" onClick={() => setLoginFor(a)} title={a.account?.email}>
                          {!a.account ? "Give a login" : a.account.status === "active" ? "Active" : a.account.status === "invited" ? "Invited" : "Off"}
                        </button>
                      </td>
                      <td className="text">
                        <TrackLinks id={a.id} />
                      </td>
                      <td>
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
      {creating && (
        <NewAlumnusDialog
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            done();
            setCreating(false);
            setCreated(c);
          }}
        />
      )}
      {created && <CreatedDialog value={created} onClose={() => setCreated(null)} />}
      <FromRostersDialog open={fromRosters} onClose={() => setFromRosters(false)} suggestions={q.data?.suggestions ?? []} onDone={done} />
      {loginFor && <LoginDialog alum={loginFor} onClose={() => setLoginFor(null)} onDone={done} />}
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

// ─── New alumnus ──────────────────────────────────────────────────────────────

function NewAlumnusDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (c: { id: string; name: string; account: Account | null }) => void }) {
  const { toast } = useSession();
  const year = new Date().getFullYear();
  const [f, setF] = useState({ firstName: "", lastName: "", nowAt: "", alumniYear: String(year), gradYear: "", primaryPosition: "", bats: "", throws: "", feet: "", inches: "", weightLb: "", hometown: "", email: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const num = (s: string) => (s.trim() ? Number(s) : undefined);
  const create = useMutation({
    mutationFn: () => {
      const height = f.feet ? Number(f.feet) * 12 + (Number(f.inches) || 0) : undefined;
      return api<{ id: string; account: Account | null }>("/api/alumni", {
        body: {
          firstName: f.firstName.trim(),
          lastName: f.lastName.trim(),
          alumniYear: Number(f.alumniYear),
          nowAt: f.nowAt.trim() || undefined,
          gradYear: num(f.gradYear),
          primaryPosition: f.primaryPosition.trim() || undefined,
          bats: f.bats || undefined,
          throws: f.throws || undefined,
          heightIn: height,
          weightLb: num(f.weightLb),
          hometown: f.hometown.trim() || undefined,
          email: f.email.trim() || undefined,
        },
      });
    },
    onSuccess: (r) => onCreated({ id: r.id, name: `${f.firstName.trim()} ${f.lastName.trim()}`, account: r.account }),
    onError: (e) => toast((e as Error).message, true),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog
      open
      wide
      title="Add an alumnus"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="new-alumnus" disabled={create.isPending || !f.firstName.trim() || !f.lastName.trim()}>
            {create.isPending ? "Adding…" : f.email.trim() ? "Add and create login" : "Add alumnus"}
          </button>
        </>
      }
    >
      <form id="new-alumnus" className="alumni-form" onSubmit={submit}>
        <label className="field">
          First name
          <input value={f.firstName} onChange={set("firstName")} required maxLength={60} autoFocus />
        </label>
        <label className="field">
          Last name
          <input value={f.lastName} onChange={set("lastName")} required maxLength={60} />
        </label>
        <label className="field span-2">
          Now at <small>school or team</small>
          <input value={f.nowAt} onChange={set("nowAt")} maxLength={120} placeholder="University of Kentucky, Blue Jays organization…" />
        </label>
        <label className="field">
          Moved on from GLC in
          <input type="number" min={1990} max={2100} value={f.alumniYear} onChange={set("alumniYear")} required />
        </label>
        <label className="field">
          High school class of
          <input type="number" min={1990} max={2100} value={f.gradYear} onChange={set("gradYear")} />
        </label>
        <label className="field">
          Position
          <input value={f.primaryPosition} onChange={set("primaryPosition")} maxLength={4} placeholder="RHP, SS, C…" />
        </label>
        <div className="row" style={{ gap: 8 }}>
          <label className="field" style={{ flex: 1 }}>
            Bats
            <select value={f.bats} onChange={set("bats")}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
              <option value="S">Switch</option>
            </select>
          </label>
          <label className="field" style={{ flex: 1 }}>
            Throws
            <select value={f.throws} onChange={set("throws")}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
            </select>
          </label>
        </div>
        <div className="row" style={{ gap: 8, alignItems: "end" }}>
          <label className="field" style={{ flex: 1 }}>
            Height <small>ft</small>
            <input inputMode="numeric" value={f.feet} onChange={set("feet")} maxLength={1} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <small>in</small>
            <input inputMode="numeric" value={f.inches} onChange={set("inches")} maxLength={2} />
          </label>
          <label className="field" style={{ flex: 1.3 }}>
            Weight <small>lb</small>
            <input inputMode="numeric" value={f.weightLb} onChange={set("weightLb")} maxLength={3} />
          </label>
        </div>
        <label className="field">
          Hometown
          <input value={f.hometown} onChange={set("hometown")} maxLength={120} />
        </label>
        <fieldset className="login-box span-2">
          <legend>Their login (optional)</legend>
          <label className="field">
            Email
            <input type="email" value={f.email} onChange={set("email")} maxLength={200} placeholder="Leave blank to add one later" />
          </label>
          <p className="muted" style={{ margin: 0 }}>
            With an email they get a player login: they can log their workouts and see their own profile and video. You'll get a link to send them.
          </p>
        </fieldset>
      </form>
    </Dialog>
  );
}

function CreatedDialog({ value, onClose }: { value: { id: string; name: string; account: Account | null }; onClose: () => void }) {
  const first = value.name.split(" ")[0];
  return (
    <Dialog
      open
      title={`${value.name} is set up`}
      onClose={onClose}
      footer={
        <button className="btn primary" type="button" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="stack">
        {value.account && (
          <>
            <h3 style={{ margin: 0 }}>Send {first} their login</h3>
            <LinkShare person={{ name: value.name, email: value.account.email }} link={value.account.link} where="the Alumni page" />
          </>
        )}
        <h3 style={{ margin: value.account ? "8px 0 0" : 0 }}>Start tracking</h3>
        <div className="next-steps">
          <Link className="btn" to={`/players/${value.id}/testing`}>
            Add testing numbers or lifts
          </Link>
          <Link className="btn" to={`/players/${value.id}/trackman`}>
            Add a TrackMan session
          </Link>
          <Link className="btn" to={`/players/${value.id}/video`}>
            Upload video
          </Link>
          <Link className="btn" to={`/players/${value.id}/workouts`}>
            Put them on a program
          </Link>
        </div>
      </div>
    </Dialog>
  );
}

function LoginDialog({ alum, onClose, onDone }: { alum: Alum; onClose: () => void; onDone: () => void }) {
  const { toast } = useSession();
  const [email, setEmail] = useState("");
  const [made, setMade] = useState<Account | null>(null);
  const make = useMutation({
    mutationFn: () => api<Account>(`/api/alumni/${alum.id}/account`, { body: alum.account ? {} : { email: email.trim() } }),
    onSuccess: (r) => {
      setMade(r);
      onDone();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const name = fullName(alum);
  if (made) return <LinkDialog value={{ person: { name, email: made.email }, link: made.link }} onClose={onClose} />;
  const a = alum.account;
  return (
    <Dialog
      open
      title={`${name}'s login`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          {a?.status !== "off" && (
            <button className="btn primary" type="button" disabled={make.isPending || (!a && !email.trim())} onClick={() => make.mutate()}>
              {!a ? "Create login" : a.status === "invited" ? "New invite link" : "Password reset link"}
            </button>
          )}
        </>
      }
    >
      {!a && (
        <>
          <p className="muted" style={{ marginTop: 0 }}>
            A player login lets {alum.firstName} log workouts and see their own profile and video. You'll get a link to send them.
          </p>
          <label className="field">
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoFocus />
          </label>
        </>
      )}
      {a && (
        <p style={{ marginTop: 0 }}>
          <b>{a.email}</b>
          <br />
          {a.status === "active"
            ? `Active${a.lastLoginAt ? `, last signed in ${formatDay(a.lastLoginAt.slice(0, 10))}` : ""}. If they've forgotten their password, make a reset link.`
            : a.status === "invited"
              ? "Invited, but they haven't set a password yet. Make a new link if the first one expired or got lost."
              : "This login is switched off. An admin can switch it back on under People."}
        </p>
      )}
    </Dialog>
  );
}

// ─── Existing players ─────────────────────────────────────────────────────────

function FromRostersDialog({ open, onClose, suggestions, onDone }: { open: boolean; onClose: () => void; suggestions: Suggestion[]; onDone: () => void }) {
  const { toast } = useSession();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Map<string, Suggestion>>(new Map());
  const [year, setYear] = useState(new Date().getFullYear());
  const found = useQuery({
    queryKey: ["player-search", search],
    queryFn: () => api<{ players: Suggestion[] }>(`/api/players?search=${encodeURIComponent(search)}`),
    enabled: open && search.trim().length > 1,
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
      title="Move former players to alumni"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!picked.size || save.isPending} onClick={() => save.mutate()}>
            Move {picked.size || ""} to alumni
          </button>
        </>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        For players already in the system, so their game stats, video and development history come with them.
      </p>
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
      {!results.length && <p className="muted">{search.trim().length > 1 ? "No players match." : "Everyone from past rosters is on a current team or already an alumnus. Search by name instead."}</p>}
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
      <p className="muted" style={{ marginBottom: 0 }}>
        Name, position and size are on their profile: <Link to={`/players/${alum.id}`}>open profile</Link>.
      </p>
    </Dialog>
  );
}
