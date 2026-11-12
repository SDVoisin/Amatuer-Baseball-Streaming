/** The organization at a glance: who's improving, who leads, and what was entered lately. */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { METRIC_BY_KEY, formatMetric } from "@diamond/shared";
import { api } from "../../api";
import { openFind } from "../../components/AppShell";
import { Icon, type IconName } from "../../components/Icon";
import { useSession } from "../../session";
import { type DevPlayer, type DevTeam, formatDay, fullName } from "../../dev/types";

interface Overview {
  season: { name: string; year: number } | null;
  counts: { players: number; teams: number; testEvents: number; tmSessions30: number; videos: number };
  teams: DevTeam[];
  recentEvents: { id: string; name: string; date: string; kind: string; players: number }[];
  recentSessions: { id: string; kind: string; date: string; title: string | null; playerId: string; firstName: string; lastName: string }[];
  leaders: { metric: string; top: { playerId: string; value: number; date: string; player?: DevPlayer }[] }[];
  improvers: { playerId: string; metric: string; from: number; to: number; gainPct: number; player?: DevPlayer }[];
}

const ACTIONS: { to: string; icon: IconName; title: string; sub: string }[] = [
  { to: "/dev/testing?new=1", icon: "testing", title: "New test day", sub: "Enter results or paste a sheet" },
  { to: "/dev/strength?log=1", icon: "strength", title: "Log a lift", sub: "Weight and reps to an estimated max" },
  { to: "/dev/trackman/new?kind=bullpen", icon: "trackman", title: "Enter a bullpen", sub: "From the TrackMan report" },
  { to: "/dev/trackman/new?kind=hitting", icon: "video", title: "Enter a hitting session", sub: "Exit velo, launch, distance" },
  { to: "/compare", icon: "compare", title: "Compare swings", sub: "Two videos side by side, slowed down" },
  { to: "/dev/discipline", icon: "discipline", title: "Plate discipline", sub: "Chase, zone swing, PD score" },
];

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

/** The staff home: a greeting, shortcuts to the everyday jobs, then the numbers. */
function Hero({ season, players, teams }: { season: string | null; players: number; teams: number }) {
  const { me } = useSession();
  const first = me?.user.name.split(" ")[0] ?? "";
  return (
    <section className="dev-hero" aria-label="Shortcuts">
      <div className="dev-hero-text">
        <p className="hello">
          {greeting()}
          {first ? `, ${first}` : ""}.
        </p>
        <p className="muted-light">
          {players ? `${players} players on ${teams} teams${season ? ` in ${season}` : ""}.` : "Start by importing your rosters on the Teams and rosters page."}
        </p>
        <button type="button" className="hero-find" onClick={openFind}>
          <Icon name="search" size={18} />
          Find a player
        </button>
      </div>
      <div className="quick-actions">
        {ACTIONS.map((a) => (
          <Link key={a.to} className="qa" to={a.to}>
            <Icon name={a.icon} size={22} />
            <span>
              <b>{a.title}</b>
              <small>{a.sub}</small>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function DevOverview() {
  const q = useQuery({ queryKey: ["dev-overview"], queryFn: () => api<Overview>("/api/dev/overview") });
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const d = q.data;
  const team = new Map(d.teams.map((t) => [t.id, t]));
  if (!d.counts.players)
    return (
      <>
        <Hero season={d.season?.name ?? null} players={0} teams={0} />
      <div className="empty">
        Add your teams and rosters on the <Link to="/league">Teams and rosters</Link> page first. Then testing, strength and TrackMan data can be entered for every player.
      </div>
      </>
    );
  return (
    <>
      <Hero season={d.season?.name ?? null} players={d.counts.players} teams={d.counts.teams} />
      <div className="stat-tiles" style={{ marginBottom: 24 }}>
        <div className="tile">
          <b className="num">{d.counts.players}</b>
          <span>Players on {d.counts.teams} teams{d.season ? `, ${d.season.name}` : ""}</span>
        </div>
        <Link className="tile" to="/dev/testing">
          <b className="num">{d.counts.testEvents}</b>
          <span>Test events</span>
        </Link>
        <Link className="tile" to="/dev/trackman">
          <b className="num">{d.counts.tmSessions30}</b>
          <span>TrackMan sessions in the last 30 days</span>
        </Link>
        <div className="tile">
          <b className="num">{d.counts.videos}</b>
          <span>Development videos</span>
        </div>
      </div>

      <div className="grid-2">
        <section className="panel">
          <h3>Most improved</h3>
          <p className="muted" style={{ margin: "4px 0 8px", fontSize: 13 }}>The biggest gain in each test since the player's previous result.</p>
          {!d.improvers.length ? (
            <p className="muted">Shows up once players have been tested twice.</p>
          ) : (
            <ol className="leader-list">
              {d.improvers.map((r) => {
                const def = METRIC_BY_KEY[r.metric]!;
                return (
                  <li key={`${r.playerId}${r.metric}`}>
                    <Link to={`/players/${r.playerId}/testing`}>{r.player ? fullName(r.player) : "Player"}</Link>
                    <span className="muted">
                      {def.label}: {formatMetric(def, r.from)} → {formatMetric(def, r.to)} {def.unit}
                    </span>
                    <b className="num up">+{r.gainPct.toFixed(1)}%</b>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
        <section className="panel">
          <h3>Recent activity</h3>
          {!d.recentEvents.length && !d.recentSessions.length && <p className="muted">Nothing entered yet.</p>}
          <ul className="activity">
            {d.recentEvents.map((e) => (
              <li key={e.id}>
                <span className="muted">{formatDay(e.date, { month: "short", day: "numeric" })}</span>
                <Link to={`/dev/testing/${e.id}`}>{e.name}</Link>
                <span className="muted">{e.players} players</span>
              </li>
            ))}
            {d.recentSessions.map((s) => (
              <li key={s.id}>
                <span className="muted">{formatDay(s.date, { month: "short", day: "numeric" })}</span>
                <Link to={`/dev/trackman/${s.id}`}>
                  {s.kind === "bullpen" ? "Bullpen" : "Hitting"}: {s.firstName} {s.lastName}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {d.leaders.length > 0 && (
        <section className="section" style={{ marginTop: 24 }}>
          <h2>Leaders</h2>
          <p className="muted" style={{ marginTop: -6 }}>Each player's most recent result.</p>
          <div className="grid-3">
            {d.leaders.map((l) => {
              const def = METRIC_BY_KEY[l.metric]!;
              return (
                <div key={l.metric} className="panel">
                  <h3>{def.label}</h3>
                  <ol className="leader-list compact">
                    {l.top.map((r) => (
                      <li key={r.playerId}>
                        <Link to={`/players/${r.playerId}/testing`}>{r.player ? fullName(r.player) : "Player"}</Link>
                        <span className="muted">{team.get(r.player?.teamId ?? "")?.name ?? ""}</span>
                        <b className="num">
                          {formatMetric(def, r.value)} <small>{def.unit}</small>
                        </b>
                      </li>
                    ))}
                  </ol>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
