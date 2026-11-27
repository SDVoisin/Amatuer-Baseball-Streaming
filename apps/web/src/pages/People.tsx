/**
 * People (admins): invite coaches, operators, players, parents and recruiters; link them to the
 * teams they work with or the player they are (or look after); reset passwords; switch accounts off.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { type PlayerT, type Team, api } from "../api";
import { Dialog } from "../components/Dialog";
import { formatDateTime } from "../format";
import { useSession } from "../session";
import { ROLE_NAMES } from "./Account";

interface Person {
  id: string;
  email: string;
  name: string;
  role: string;
  status: "active" | "invited" | "off";
  lastLoginAt: string | null;
  teams: { teamId: string; name: string; season: string }[];
  players: { playerId: string; relation: "self" | "guardian"; firstName: string; lastName: string }[];
  openLink: { purpose: string; expiresAt: string } | null;
}
export type WelcomeLink = { path: string; purpose: "invite" | "reset"; expiresAt: string };
type Link = WelcomeLink;

const ROLE_HELP: Record<string, string> = {
  admin: "Everything, including people and league setup",
  operator: "Runs the cameras and control room, tags pitches, uploads video",
  coach: "Sees all development data, video and stats; edits their own team's roster",
  player: "Their own profile, their team's games and their reels",
  parent: "Their child's profile, consent and outside sharing",
  recruiter: "Only what's shared with them by link",
};
const STATUS_TEXT = { active: "Active", invited: "Invited", off: "Switched off" };

function useAllTeams() {
  const leagues = useQuery({ queryKey: ["leagues"], queryFn: () => api<{ leagues: { seasons: { id: string; name: string; year: number }[] }[] }>("/api/leagues") });
  const seasons = (leagues.data?.leagues.flatMap((l) => l.seasons) ?? []).sort((a, b) => b.year - a.year);
  const qs = useQueries({
    queries: seasons.map((s) => ({ queryKey: ["season", s.id], queryFn: () => api<{ teams: Team[] }>(`/api/seasons/${s.id}`) })),
  });
  return seasons.map((s, i) => ({ season: s, teams: qs[i]?.data?.teams ?? [] })).filter((x) => x.teams.length);
}

export function PeoplePage() {
  const { me } = useSession();
  const q = useQuery({ queryKey: ["people"], queryFn: () => api<{ users: Person[] }>("/api/users") });
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  const [link, setLink] = useState<{ person: { name: string; email: string }; link: Link } | null>(null);
  const [filter, setFilter] = useState("");
  const f = filter.trim().toLowerCase();
  const people = (q.data?.users ?? []).filter((p) => !f || `${p.name} ${p.email} ${p.role}`.toLowerCase().includes(f));
  const newLink = useMutation({
    mutationFn: (p: Person) => api<{ link: Link }>(`/api/users/${p.id}/link`, { method: "POST" }).then((r) => ({ person: p, link: r.link })),
    onSuccess: (r) => setLink(r),
  });

  return (
    <main className="page">
      <div className="page-head">
        <h1>People</h1>
        <div className="actions">
          <input type="search" placeholder="Find someone" aria-label="Find someone" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className="btn primary" type="button" onClick={() => setEditing("new")}>
            Invite someone
          </button>
        </div>
      </div>
      <p className="muted" style={{ marginTop: -12, maxWidth: "70ch" }}>
        Inviting someone gives you a one-time link to send them by email or text. They open it and choose their own password. If someone forgets their password, send them a new link.
      </p>
      {q.isLoading && <p className="muted">Loading…</p>}
      {people.length > 0 && (
        <div className="table-scroll">
          <table className="stats">
            <thead>
              <tr>
                <th>Name</th>
                <th className="text">Role</th>
                <th className="text">Team or player</th>
                <th className="text">Status</th>
                <th>Last signed in</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} style={p.status === "off" ? { color: "var(--ink-2)" } : undefined}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="muted" style={{ fontSize: 13 }}>
                      {p.email}
                    </div>
                  </td>
                  <td className="text">{ROLE_NAMES[p.role] ?? p.role}</td>
                  <td className="text" style={{ whiteSpace: "normal", maxWidth: 260 }}>
                    {[
                      ...p.teams.map((t) => t.name),
                      ...p.players.map((x) => (x.relation === "guardian" ? `Parent of ${x.firstName} ${x.lastName}` : `${x.firstName} ${x.lastName}`)),
                    ].join(", ") || "–"}
                  </td>
                  <td className="text">
                    <span className={`status ${p.status === "active" ? "ready" : p.status === "off" ? "failed" : "working"}`}>{STATUS_TEXT[p.status]}</span>
                  </td>
                  <td>{p.lastLoginAt ? formatDateTime(p.lastLoginAt) : "Never"}</td>
                  <td style={{ textAlign: "right" }}>
                    <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                      {p.status !== "off" && p.id !== me?.user.id && (
                        <button className="btn small" type="button" disabled={newLink.isPending} onClick={() => newLink.mutate(p)}>
                          {p.status === "invited" ? "New invite link" : "Password reset link"}
                        </button>
                      )}
                      <button className="btn small ghost" type="button" onClick={() => setEditing(p)}>
                        Edit
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PersonDialog
        person={editing}
        onClose={() => setEditing(null)}
        onInvited={(person, l) => {
          setEditing(null);
          setLink({ person, link: l });
        }}
      />
      <LinkDialog value={link} onClose={() => setLink(null)} />
    </main>
  );
}

export function LinkDialog({ value, onClose }: { value: { person: { name: string; email: string }; link: Link } | null; onClose: () => void }) {
  if (!value) return null;
  const invite = value.link.purpose === "invite";
  return (
    <Dialog
      open
      title={invite ? `Invite link for ${value.person.name}` : `Password reset link for ${value.person.name}`}
      onClose={onClose}
      footer={
        <button className="btn primary" type="button" onClick={onClose}>
          Done
        </button>
      }
    >
      <LinkShare person={value.person} link={value.link} />
    </Dialog>
  );
}

/** A welcome or reset link with ways to send it: copy, email or text. */
export function LinkShare({ person, link, where = "the People page" }: { person: { name: string; email: string }; link: Link; where?: string }) {
  const { toast } = useSession();
  const url = `${window.location.origin}${link.path}`;
  const invite = link.purpose === "invite";
  const first = person.name.split(" ")[0];
  const subject = invite ? "Your Great Lake Canadians account" : "Reset your Great Lake Canadians password";
  const body = invite
    ? `Hi ${first},\n\nHere's your link to set up your Great Lake Canadians account, for player development, game video and profiles:\n\n${url}\n\nOpen it and choose a password. The link works once and expires in 14 days.`
    : `Hi ${first},\n\nHere's a link to choose a new password:\n\n${url}\n\nIt works once and expires in 3 days.`;
  return (
    <div className="stack">
      <p style={{ margin: 0 }}>
        Send this link to {first}. It works once and expires {formatDateTime(link.expiresAt)}. You can always make a new one from {where}.
      </p>
      <div className="code" style={{ wordBreak: "break-all" }}>
        {url}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn" type="button" onClick={() => void navigator.clipboard?.writeText(url).then(() => toast("Link copied"))}>
          Copy link
        </button>
        <a className="btn" href={`mailto:${person.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>
          Email it
        </a>
        <a className="btn" href={`sms:?&body=${encodeURIComponent(body)}`}>
          Text it
        </a>
      </div>
    </div>
  );
}

function PersonDialog({ person, onClose, onInvited }: { person: Person | "new" | null; onClose: () => void; onInvited: (p: { name: string; email: string }, l: Link) => void }) {
  const qc = useQueryClient();
  const { me, toast } = useSession();
  const isNew = person === "new";
  const existing = person && person !== "new" ? person : null;
  const [form, setForm] = useState({ name: "", email: "", role: "coach", teamIds: [] as string[], players: [] as Person["players"] });
  useEffect(() => {
    if (!person) return;
    setForm(
      existing
        ? { name: existing.name, email: existing.email, role: existing.role, teamIds: existing.teams.map((t) => t.teamId), players: existing.players }
        : { name: "", email: "", role: "coach", teamIds: [], players: [] },
    );
  }, [person]); // eslint-disable-line react-hooks/exhaustive-deps
  const teams = useAllTeams();
  const [search, setSearch] = useState("");
  const found = useQuery({
    queryKey: ["players", "search", search],
    queryFn: () => api<{ players: PlayerT[] }>(`/api/players?search=${encodeURIComponent(search)}`),
    enabled: search.trim().length >= 2,
  });
  const usesTeams = ["coach", "operator"].includes(form.role);
  const usesPlayers = ["player", "parent"].includes(form.role);
  const payload = () => ({
    name: form.name,
    email: form.email,
    role: form.role,
    teamIds: usesTeams ? form.teamIds : [],
    players: usesPlayers ? form.players.map((p) => ({ playerId: p.playerId, relation: form.role === "parent" ? "guardian" : "self" })) : [],
  });
  const save = useMutation({
    mutationFn: async () => {
      if (isNew) return api<{ link: Link }>("/api/users", { body: payload() });
      await api(`/api/users/${existing!.id}`, { method: "PATCH", body: payload() });
      return { link: null };
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["people"] });
      if (r.link) onInvited({ name: form.name, email: form.email }, r.link);
      else {
        toast("Saved");
        onClose();
      }
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const toggle = useMutation({
    mutationFn: (disabled: boolean) => api(`/api/users/${existing!.id}`, { method: "PATCH", body: { disabled } }),
    onSuccess: (_r, disabled) => {
      void qc.invalidateQueries({ queryKey: ["people"] });
      toast(disabled ? `${existing!.name} can no longer sign in` : `${existing!.name} can sign in again`);
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const playerChoices = useMemo(() => (found.data?.players ?? []).filter((p) => !form.players.some((x) => x.playerId === p.id)).slice(0, 8), [found.data, form.players]);
  if (!person) return null;
  const valid = form.name.trim() && /\S+@\S+\.\S+/.test(form.email);
  return (
    <Dialog
      open
      title={isNew ? "Invite someone" : `Edit ${existing!.name}`}
      onClose={onClose}
      footer={
        <>
          {existing && existing.id !== me?.user.id && (
            <button className="btn danger" type="button" style={{ marginRight: "auto" }} disabled={toggle.isPending} onClick={() => toggle.mutate(existing.status !== "off")}>
              {existing.status === "off" ? "Switch account back on" : "Switch account off"}
            </button>
          )}
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {isNew ? "Create account and get link" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="row" style={{ gap: 12 }}>
          <label className="field" style={{ flex: 1 }}>
            <span>Name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus={isNew} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span>Email (they sign in with this)</span>
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </label>
        </div>
        <label className="field">
          <span>Role</span>
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} disabled={existing?.id === me?.user.id}>
            {Object.entries(ROLE_NAMES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>
            {ROLE_HELP[form.role]}
          </span>
        </label>
        {usesTeams && (
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
            <legend style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 6 }}>{form.role === "coach" ? "Teams they coach" : "Teams they work with"}</legend>
            {!teams.length && <p className="muted" style={{ margin: 0 }}>No teams yet. Add them on the League page.</p>}
            {teams.map(({ season, teams: list }) => (
              <div key={season.id} className="stack" style={{ gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {season.name}
                </span>
                <div className="row" style={{ flexWrap: "wrap", gap: "4px 16px" }}>
                  {list.map((t) => (
                    <label key={t.id} className="row" style={{ gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={form.teamIds.includes(t.id)}
                        onChange={(e) => setForm({ ...form, teamIds: e.target.checked ? [...form.teamIds, t.id] : form.teamIds.filter((x) => x !== t.id) })}
                      />
                      {t.name}
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </fieldset>
        )}
        {usesPlayers && (
          <div className="stack" style={{ gap: 6 }}>
            <span style={{ fontSize: 13, color: "var(--ink-2)" }}>{form.role === "parent" ? "Their child (or children)" : "Which player they are"}</span>
            {form.players.map((p) => (
              <div key={p.playerId} className="row" style={{ gap: 8 }}>
                <strong>
                  {p.firstName} {p.lastName}
                </strong>
                <button className="btn ghost small" type="button" onClick={() => setForm({ ...form, players: form.players.filter((x) => x.playerId !== p.playerId) })}>
                  Remove
                </button>
              </div>
            ))}
            {(form.role === "parent" || !form.players.length) && (
              <>
                <input type="search" placeholder="Type a player's name" aria-label="Find a player" value={search} onChange={(e) => setSearch(e.target.value)} />
                {playerChoices.length > 0 && (
                  <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                    {playerChoices.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="chip"
                        onClick={() => {
                          setForm({ ...form, players: [...form.players, { playerId: p.id, relation: form.role === "parent" ? "guardian" : "self", firstName: p.firstName, lastName: p.lastName }] });
                          setSearch("");
                        }}
                      >
                        {p.firstName} {p.lastName}
                        {p.gradYear ? ` '${String(p.gradYear).slice(2)}` : ""}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
