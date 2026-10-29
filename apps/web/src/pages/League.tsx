/**
 * League setup: seasons, teams and rosters. Admins manage seasons and teams; coaches manage the
 * rosters of the teams they coach (operators can manage any roster).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { POSITIONS, type RosterRow, parseRosterText } from "@diamond/shared";
import { type PlayerT, type Team, api } from "../api";
import { Dialog } from "../components/Dialog";
import { useSession } from "../session";

type LeagueList = { leagues: { id: string; name: string; seasons: { id: string; name: string; year: number; inningsPerGame: number }[] }[] };
type SeasonDetail = { season: { id: string; name: string; year: number; inningsPerGame: number }; teams: Team[] };
type TeamDetail = { team: Team; roster: { rosterId: string; jerseyNumber: string | null; player: PlayerT }[] };

const SEASON_KEY = "diamond.league.season";

export function LeaguePage() {
  const { can, me } = useSession();
  const leagues = useQuery({ queryKey: ["leagues"], queryFn: () => api<LeagueList>("/api/leagues") });
  const league = leagues.data?.leagues[0];
  const seasons = useMemo(() => [...(league?.seasons ?? [])].sort((a, b) => b.year - a.year || b.name.localeCompare(a.name)), [league]);
  const [seasonId, setSeasonId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(SEASON_KEY);
    } catch {
      return null;
    }
  });
  const current = seasons.find((s) => s.id === seasonId) ?? seasons[0];
  useEffect(() => {
    if (!current) return;
    try {
      localStorage.setItem(SEASON_KEY, current.id);
    } catch {
      /* remembered for this visit only */
    }
  }, [current]);
  const season = useQuery({
    queryKey: ["season", current?.id],
    queryFn: () => api<SeasonDetail>(`/api/seasons/${current!.id}`),
    enabled: Boolean(current),
  });
  const [teamId, setTeamId] = useState<string | null>(null);
  const teams = season.data?.teams ?? [];
  // Coaches land on their own team.
  const myTeam = teams.find((t) => me?.teamIds.includes(t.id));
  const team = teams.find((t) => t.id === teamId) ?? myTeam ?? teams[0];
  const [dialog, setDialog] = useState<null | "season" | "editSeason" | "team" | "editTeam">(null);

  if (leagues.isLoading) return <main className="page"><p className="muted">Loading…</p></main>;
  if (!league) return <main className="page"><div className="empty">No league has been set up yet.</div></main>;

  return (
    <main className="page">
      <div className="page-head">
        <h1>{league.name}</h1>
        <div className="actions">
          {seasons.length > 0 && (
            <label className="row" style={{ gap: 8 }}>
              <span className="muted">Season</span>
              <select value={current?.id} onChange={(e) => { setSeasonId(e.target.value); setTeamId(null); }}>
                {seasons.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {can.admin && current && (
            <button className="btn" type="button" onClick={() => setDialog("editSeason")}>
              Edit season
            </button>
          )}
          {can.admin && (
            <button className="btn" type="button" onClick={() => setDialog("season")}>
              New season
            </button>
          )}
        </div>
      </div>

      {!current ? (
        <div className="empty">
          <p>Start by adding this year's season. Teams, rosters and the schedule all belong to a season.</p>
          {can.admin && (
            <button className="btn primary" type="button" onClick={() => setDialog("season")}>
              Add a season
            </button>
          )}
        </div>
      ) : (
        <div className="league-grid">
          <section className="section">
            <div className="row" style={{ marginBottom: 12 }}>
              <h2 style={{ margin: 0 }}>Teams</h2>
              {can.admin && (
                <button className="btn small" type="button" style={{ marginLeft: "auto" }} onClick={() => setDialog("team")}>
                  Add team
                </button>
              )}
            </div>
            {season.isLoading && <p className="muted">Loading teams…</p>}
            {season.data && !teams.length && <div className="empty">No teams in {current.name} yet.</div>}
            <ul className="team-list" aria-label="Teams">
              {teams.map((t) => (
                <li key={t.id}>
                  <button type="button" aria-pressed={team?.id === t.id} onClick={() => setTeamId(t.id)}>
                    <span className="swatch" style={{ background: t.color ?? "var(--rule-strong)" }} aria-hidden="true" />
                    <span>{t.name}</span>
                    <span className="muted">{t.shortName}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section className="section">{team && <RosterPanel team={team} onEdit={can.admin ? () => setDialog("editTeam") : undefined} />}</section>
        </div>
      )}

      <SeasonDialog
        open={dialog === "season" || dialog === "editSeason"}
        leagueId={league.id}
        season={dialog === "editSeason" ? current : undefined}
        onClose={() => setDialog(null)}
        onSaved={(id) => setSeasonId(id)}
      />
      {current && (
        <TeamDialog
          open={dialog === "team" || dialog === "editTeam"}
          seasonId={current.id}
          team={dialog === "editTeam" ? team : undefined}
          onClose={() => setDialog(null)}
          onSaved={(id) => setTeamId(id)}
        />
      )}
    </main>
  );
}

function SeasonDialog({
  open,
  leagueId,
  season,
  onClose,
  onSaved,
}: {
  open: boolean;
  leagueId: string;
  season?: { id: string; name: string; year: number; inningsPerGame: number };
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const year = new Date().getFullYear();
  const [form, setForm] = useState({ name: "", year, inningsPerGame: 7 });
  useEffect(() => {
    if (open) setForm(season ? { name: season.name, year: season.year, inningsPerGame: season.inningsPerGame } : { name: `${year} season`, year, inningsPerGame: 7 });
  }, [open, season, year]);
  const save = useMutation({
    mutationFn: () =>
      season
        ? api<{ season: { id: string } }>(`/api/seasons/${season.id}`, { method: "PATCH", body: form })
        : api<{ season: { id: string } }>("/api/seasons", { body: { ...form, leagueId } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["leagues"] });
      void qc.invalidateQueries({ queryKey: ["season"] });
      onSaved(r.season.id);
      toast(season ? "Season saved" : "Season added");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={open}
      title={season ? "Edit season" : "New season"}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!form.name.trim() || save.isPending} onClick={() => save.mutate()}>
            {season ? "Save season" : "Add season"}
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="2027 summer" />
        </label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field" style={{ flex: 1 }}>
            <span>Year</span>
            <input type="number" value={form.year} onChange={(e) => setForm({ ...form, year: Number(e.target.value) })} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span>Innings per game</span>
            <input type="number" min={1} max={12} value={form.inningsPerGame} onChange={(e) => setForm({ ...form, inningsPerGame: Number(e.target.value) })} />
          </label>
        </div>
      </div>
    </Dialog>
  );
}

function TeamDialog({ open, seasonId, team, onClose, onSaved }: { open: boolean; seasonId: string; team?: Team; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [form, setForm] = useState({ name: "", shortName: "", color: "#1d5c3f" });
  useEffect(() => {
    if (open) setForm(team ? { name: team.name, shortName: team.shortName, color: team.color ?? "#1d5c3f" } : { name: "", shortName: "", color: "#1d5c3f" });
  }, [open, team]);
  // Suggest a short name from the team name.
  // An acronym already in the name ("GLC 17U Black") is the short name; otherwise the initials.
  const words = form.name.split(/\s+/).filter(Boolean);
  const acronym = words.find((w) => /^[A-Z]{2,5}$/.test(w));
  const suggested = (acronym ?? words.map((w) => (/^\d/.test(w) ? w : w[0])).join(""))
    .toUpperCase()
    .slice(0, 6);
  const save = useMutation({
    mutationFn: () =>
      team
        ? api<{ team: Team }>(`/api/teams/${team.id}`, { method: "PATCH", body: { ...form, shortName: form.shortName || suggested } })
        : api<{ team: Team }>("/api/teams", { body: { ...form, shortName: form.shortName || suggested, seasonId } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["season", seasonId] });
      onSaved(r.team.id);
      toast(team ? "Team saved" : "Team added");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/teams/${team!.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["season", seasonId] });
      toast("Team removed");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={open}
      title={team ? `Edit ${team.name}` : "Add team"}
      onClose={onClose}
      footer={
        <>
          {team && (
            <button className="btn danger" type="button" style={{ marginRight: "auto" }} disabled={remove.isPending} onClick={() => remove.mutate()}>
              Remove team
            </button>
          )}
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!form.name.trim() || !(form.shortName || suggested) || save.isPending} onClick={() => save.mutate()}>
            {team ? "Save team" : "Add team"}
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="field">
          <span>Team name</span>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="GLC 17U Black" />
        </label>
        <div className="row" style={{ gap: 12, alignItems: "flex-end" }}>
          <label className="field" style={{ flex: 1 }}>
            <span>Short name (scoreboard, up to 6 letters)</span>
            <input
              value={form.shortName}
              maxLength={6}
              placeholder={suggested || "GLC"}
              onChange={(e) => setForm({ ...form, shortName: e.target.value.toUpperCase() })}
              onBlur={() => !form.shortName && suggested && setForm((f) => ({ ...f, shortName: suggested }))}
            />
          </label>
          <label className="field">
            <span>Colour</span>
            <input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} style={{ width: 64, height: 40, padding: 2 }} />
          </label>
        </div>
      </form>
    </Dialog>
  );
}

function RosterPanel({ team, onEdit }: { team: Team; onEdit?: () => void }) {
  const qc = useQueryClient();
  const { can, me, toast } = useSession();
  const q = useQuery({ queryKey: ["team", team.id], queryFn: () => api<TeamDetail>(`/api/teams/${team.id}`) });
  const canEdit = can.tag || (me?.user.role === "coach" && me.teamIds.includes(team.id));
  const [dialog, setDialog] = useState<null | "add" | "paste">(null);
  const remove = useMutation({
    mutationFn: (rosterId: string) => api(`/api/roster/${rosterId}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team", team.id] }),
    onError: (e) => toast((e as Error).message, true),
  });
  const roster = [...(q.data?.roster ?? [])].sort((a, b) => Number(a.jerseyNumber ?? 999) - Number(b.jerseyNumber ?? 999) || a.player.lastName.localeCompare(b.player.lastName));
  return (
    <>
      <div className="row" style={{ marginBottom: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0 }}>{team.name}</h2>
        <span className="muted">{roster.length} players</span>
        <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
          {onEdit && (
            <button className="btn small" type="button" onClick={onEdit}>
              Edit team
            </button>
          )}
          {canEdit && (
            <>
              <button className="btn small" type="button" onClick={() => setDialog("paste")}>
                Paste roster
              </button>
              <button className="btn small primary" type="button" onClick={() => setDialog("add")}>
                Add player
              </button>
            </>
          )}
        </div>
      </div>
      {q.isLoading && <p className="muted">Loading roster…</p>}
      {q.data && !roster.length && (
        <div className="empty">
          <p>No players on this team yet.</p>
          {canEdit && <p className="muted">Paste the roster from a spreadsheet or the team website: one player per line, with number, name, position, B/T and grad year in any order.</p>}
        </div>
      )}
      {roster.length > 0 && (
        <div className="table-scroll">
          <table className="stats">
            <thead>
              <tr>
                <th>#</th>
                <th className="text">Player</th>
                <th className="text">Pos</th>
                <th className="text">B/T</th>
                <th>Class</th>
                {canEdit && <th aria-label="Remove" />}
              </tr>
            </thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.rosterId}>
                  <td className="num">{r.jerseyNumber ?? "–"}</td>
                  <td className="text">
                    <Link to={`/players/${r.player.id}`}>
                      {r.player.firstName} {r.player.lastName}
                    </Link>
                  </td>
                  <td className="text">{r.player.primaryPosition ?? "–"}</td>
                  <td className="text">
                    {r.player.bats ?? "?"}/{r.player.throws ?? "?"}
                  </td>
                  <td>{r.player.gradYear ?? "–"}</td>
                  {canEdit && (
                    <td style={{ textAlign: "right" }}>
                      <button
                        type="button"
                        className="btn ghost small"
                        aria-label={`Take ${r.player.firstName} ${r.player.lastName} off the roster`}
                        onClick={() => remove.mutate(r.rosterId)}
                      >
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddPlayerDialog open={dialog === "add"} team={team} onClose={() => setDialog(null)} />
      <PasteRosterDialog open={dialog === "paste"} team={team} onClose={() => setDialog(null)} />
    </>
  );
}

const EMPTY_ROW: RosterRow = { jerseyNumber: null, firstName: "", lastName: "", primaryPosition: null, bats: null, throws: null, gradYear: null };

function AddPlayerDialog({ open, team, onClose }: { open: boolean; team: Team; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [p, setP] = useState<RosterRow>(EMPTY_ROW);
  useEffect(() => {
    if (open) setP(EMPTY_ROW);
  }, [open]);
  const save = useMutation({
    mutationFn: () => api<{ added: number; updated: number }>(`/api/teams/${team.id}/roster/bulk`, { body: { players: [p] } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["team", team.id] });
      void qc.invalidateQueries({ queryKey: ["players"] });
      toast(r.updated ? `${p.firstName} ${p.lastName} was already on the team; details updated` : `${p.firstName} ${p.lastName} added`);
      setP(EMPTY_ROW);
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const ok = p.firstName.trim() && p.lastName.trim();
  return (
    <Dialog
      open={open}
      title={`Add a player to ${team.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Done
          </button>
          <button className="btn primary" type="submit" form="add-player" disabled={!ok || save.isPending}>
            Add player
          </button>
        </>
      }
    >
      <form
        id="add-player"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) save.mutate();
        }}
      >
        <div className="row" style={{ gap: 12 }}>
          <label className="field" style={{ width: 80 }}>
            <span>Number</span>
            <input inputMode="numeric" maxLength={3} value={p.jerseyNumber ?? ""} onChange={(e) => setP({ ...p, jerseyNumber: e.target.value.replace(/\D/g, "") || null })} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span>First name</span>
            <input value={p.firstName} onChange={(e) => setP({ ...p, firstName: e.target.value })} autoFocus />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span>Last name</span>
            <input value={p.lastName} onChange={(e) => setP({ ...p, lastName: e.target.value })} />
          </label>
        </div>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <label className="field">
            <span>Position</span>
            <select value={p.primaryPosition ?? ""} onChange={(e) => setP({ ...p, primaryPosition: e.target.value || null })}>
              <option value="">–</option>
              {POSITIONS.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Bats</span>
            <select value={p.bats ?? ""} onChange={(e) => setP({ ...p, bats: (e.target.value || null) as RosterRow["bats"] })}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
              <option value="S">Switch</option>
            </select>
          </label>
          <label className="field">
            <span>Throws</span>
            <select value={p.throws ?? ""} onChange={(e) => setP({ ...p, throws: (e.target.value || null) as RosterRow["throws"] })}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
            </select>
          </label>
          <label className="field" style={{ width: 110 }}>
            <span>Grad year</span>
            <input inputMode="numeric" maxLength={4} value={p.gradYear ?? ""} onChange={(e) => setP({ ...p, gradYear: Number(e.target.value.replace(/\D/g, "")) || null })} />
          </label>
        </div>
      </form>
    </Dialog>
  );
}

function PasteRosterDialog({ open, team, onClose }: { open: boolean; team: Team; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [text, setText] = useState("");
  useEffect(() => {
    if (open) setText("");
  }, [open]);
  const parsed = useMemo(() => parseRosterText(text), [text]);
  const save = useMutation({
    mutationFn: () => api<{ added: number; updated: number }>(`/api/teams/${team.id}/roster/bulk`, { body: { players: parsed.rows } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["team", team.id] });
      void qc.invalidateQueries({ queryKey: ["players"] });
      toast([r.added && `${r.added} added`, r.updated && `${r.updated} updated`].filter(Boolean).join(", ") || "No changes");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={open}
      title={`Paste the ${team.name} roster`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!parsed.rows.length || save.isPending} onClick={() => save.mutate()}>
            {parsed.rows.length ? `Add ${parsed.rows.length} players` : "Add players"}
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>One player per line: number, name, position, B/T and grad year, in any order</span>
          <textarea
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"12  Holden Dietrich  CF  R/R  2027\n3, Tunks, Hayden, SS, L/R, 2026\n45  Carter O'Connor  LHP  '27"}
            style={{ fontFamily: "inherit" }}
          />
        </label>
        {parsed.rows.length > 0 && (
          <div className="table-scroll" style={{ maxHeight: 260 }}>
            <table className="stats">
              <thead>
                <tr>
                  <th>#</th>
                  <th className="text">First</th>
                  <th className="text">Last</th>
                  <th className="text">Pos</th>
                  <th className="text">B/T</th>
                  <th>Class</th>
                </tr>
              </thead>
              <tbody>
                {parsed.rows.map((r, i) => (
                  <tr key={i}>
                    <td className="num">{r.jerseyNumber ?? "–"}</td>
                    <td className="text">{r.firstName}</td>
                    <td className="text">{r.lastName}</td>
                    <td className="text">{r.primaryPosition ?? "–"}</td>
                    <td className="text">
                      {r.bats ?? "?"}/{r.throws ?? "?"}
                    </td>
                    <td>{r.gradYear ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {parsed.skipped.length > 0 && (
          <p className="error-text" style={{ margin: 0, fontSize: 13 }}>
            Skipped {parsed.skipped.map((s) => `line ${s.line}`).join(", ")}: no name found.
          </p>
        )}
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Players already on this team with the same name are updated, not added twice.
        </p>
      </div>
    </Dialog>
  );
}
