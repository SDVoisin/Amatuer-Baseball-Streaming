/**
 * The app's chrome: the GLC header with the main sections, a Manage menu for setup pages, the
 * account menu, a slide-in menu on phones, and Find (Ctrl/⌘ K or "/") to jump to any player or page.
 */
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { type PlayerT, api } from "../api";
import { useSession } from "../session";
import { GlcLogo } from "./GlcLogo";
import { Icon, type IconName } from "./Icon";

/** Any page can open Find with openFind(). */
const OPEN_FIND = "glc:find";
export const openFind = () => window.dispatchEvent(new Event(OPEN_FIND));

interface Dest {
  to: string;
  label: string;
  icon: IconName;
  hint?: string;
  end?: boolean;
}

function useDestinations() {
  const { me, can } = useSession();
  const main: Dest[] = [];
  const manage: Dest[] = [];
  if (!me) return { main, manage, extra: [] as Dest[] };
  if (me.user.role === "player" && me.playerIds[0]) main.push({ to: `/players/${me.playerIds[0]}/workouts`, label: "Workouts", icon: "strength", hint: "Your program: log weights and RPE" });
  if (can.coach) main.push({ to: "/dev", label: "Development", icon: "development", hint: "Programs, testing, strength, TrackMan" });
  main.push({ to: "/games", label: "Games", icon: "games", hint: "Schedule, scores and game video" });
  if (me.user.role !== "recruiter") main.push({ to: "/clips", label: "Video", icon: "video", hint: "Search every pitch and at-bat" });
  main.push({ to: "/players", label: "Players", icon: "players", hint: "Rosters and profiles" });
  if (can.coach) main.push({ to: "/alumni", label: "Alumni", icon: "people", hint: "Former players who still train with GLC" });
  main.push({ to: "/playlists", label: "Playlists", icon: "playlists", hint: "Reels and saved clips" });
  if (can.coach) {
    manage.push({ to: "/league", label: "Teams and rosters", icon: "league", hint: "Seasons, teams, roster imports" });
    manage.push({ to: "/fields", label: "Fields and cameras", icon: "fields", hint: "Fields and camera setup" });
  }
  if (can.admin) manage.push({ to: "/people", label: "People", icon: "people", hint: "Invite staff, players and parents" });
  // Places Find can jump to that aren't in the header.
  const extra: Dest[] = can.coach
    ? [
        { to: "/compare", label: "Compare videos", icon: "compare", hint: "Two swings or deliveries side by side, in slow motion" },
        { to: "/dev/program", label: "Program", icon: "strength", hint: "Training programs, weekly load and RPE" },
        { to: "/dev/biomech", label: "Biomechanics", icon: "development", hint: "Motion analysis of pitchers and hitters from video" },
        { to: "/dev/testing", label: "Testing", icon: "testing", hint: "Development" },
        { to: "/dev/stats", label: "Past stats", icon: "playlists", hint: "Past seasons' GameChanger team stats" },
        { to: "/dev/strength", label: "Strength", icon: "strength", hint: "Development" },
        { to: "/dev/trackman", label: "TrackMan", icon: "trackman", hint: "Development" },
        { to: "/dev/discipline", label: "Plate discipline", icon: "discipline", hint: "Development" },
        { to: "/account", label: "Your account", icon: "account" },
      ]
    : [{ to: "/account", label: "Your account", icon: "account" }];
  return { main, manage, extra };
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** Closes a popover when you click outside it or press Escape. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", click);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

export function AppHeader() {
  const { me, signOut } = useSession();
  const { main, manage } = useDestinations();
  const loc = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [find, setFind] = useState(false);
  const manageMenu = usePopover();
  const accountMenu = usePopover();

  // Leaving a page closes any open menu.
  useEffect(() => {
    setDrawer(false);
    manageMenu.setOpen(false);
    accountMenu.setOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname]);

  // Ctrl/⌘ K anywhere, or "/" when not typing, opens Find.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setFind(true);
      }
    };
    const onAsk = () => setFind(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_FIND, onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_FIND, onAsk);
    };
  }, []);

  useEffect(() => {
    document.body.classList.toggle("drawer-open", drawer);
    return () => document.body.classList.remove("drawer-open");
  }, [drawer]);

  if (!me) return null;
  const manageActive = manage.some((d) => loc.pathname.startsWith(d.to));
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn menu-btn" aria-label="Open menu" aria-expanded={drawer} onClick={() => setDrawer(true)}>
          <Icon name="menu" />
        </button>
        <Link to="/" className="brand" aria-label="Great Lake Canadians home">
          <GlcLogo className="brand-logo" />
          <span className="brand-words">
            <b>Great Lake</b>
            <b>Canadians</b>
          </span>
        </Link>
        <nav aria-label="Main" className="main-nav">
          {main.map((d) => (
            <NavLink key={d.to} to={d.to}>
              <Icon name={d.icon} size={18} />
              {d.label}
            </NavLink>
          ))}
          {manage.length > 0 && (
            <div className="menu-wrap" ref={manageMenu.ref}>
              <button
                type="button"
                className={`nav-btn${manageActive ? " active" : ""}`}
                aria-expanded={manageMenu.open}
                aria-haspopup="menu"
                onClick={() => manageMenu.setOpen(!manageMenu.open)}
              >
                <Icon name="manage" size={18} />
                Manage
              </button>
              {manageMenu.open && (
                <div className="menu" role="menu">
                  {manage.map((d) => (
                    <NavLink key={d.to} to={d.to} role="menuitem">
                      <Icon name={d.icon} />
                      <span>
                        <b>{d.label}</b>
                        <small>{d.hint}</small>
                      </span>
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          )}
        </nav>
        <button type="button" className="find-btn" onClick={() => setFind(true)} aria-label="Find a player or page">
          <Icon name="search" size={18} />
          <span className="find-label">Find a player</span>
          <kbd>{mac ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <div className="menu-wrap account" ref={accountMenu.ref}>
          <button type="button" className="avatar" aria-label={`Account: ${me.user.name}`} aria-expanded={accountMenu.open} aria-haspopup="menu" onClick={() => accountMenu.setOpen(!accountMenu.open)}>
            {initials(me.user.name)}
          </button>
          {accountMenu.open && (
            <div className="menu right" role="menu">
              <div className="menu-who">
                <b>{me.user.name}</b>
                <small>{me.user.email}</small>
              </div>
              <Link to="/account" role="menuitem">
                <Icon name="account" />
                <span>
                  <b>Your account</b>
                </span>
              </Link>
              <button type="button" role="menuitem" onClick={signOut}>
                <Icon name="signout" />
                <span>
                  <b>Sign out</b>
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      <Drawer open={drawer} onClose={() => setDrawer(false)}>
        <div className="drawer-head">
          <GlcLogo className="drawer-logo" />
          <button type="button" className="icon-btn" aria-label="Close menu" onClick={() => setDrawer(false)}>
            <Icon name="close" />
          </button>
        </div>
        <button
          type="button"
          className="find-btn wide"
          onClick={() => {
            setDrawer(false);
            setFind(true);
          }}
        >
          <Icon name="search" size={18} />
          Find a player or page
        </button>
        <nav aria-label="Main" className="drawer-nav">
          {main.map((d) => (
            <NavLink key={d.to} to={d.to}>
              <Icon name={d.icon} />
              <span>
                <b>{d.label}</b>
                <small>{d.hint}</small>
              </span>
            </NavLink>
          ))}
          {manage.length > 0 && <p className="drawer-group">Manage</p>}
          {manage.map((d) => (
            <NavLink key={d.to} to={d.to}>
              <Icon name={d.icon} />
              <span>
                <b>{d.label}</b>
                <small>{d.hint}</small>
              </span>
            </NavLink>
          ))}
        </nav>
        <div className="drawer-foot">
          <span className="avatar static">{initials(me.user.name)}</span>
          <Link to="/account">{me.user.name}</Link>
          <button type="button" className="btn small ghost-light" onClick={signOut}>
            Sign out
          </button>
        </div>
      </Drawer>

      <QuickFind open={find} onClose={() => setFind(false)} />
    </>
  );
}

function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, onClose]);
  return (
    <div className={`drawer${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer-panel" aria-label="Menu">
        {children}
      </aside>
    </div>
  );
}

/** Jump to any player by name, or to any page by its name. */
function QuickFind({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const { main, manage, extra } = useDestinations();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [sel, setSel] = useState(0);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setQ("");
      setTerm("");
      setSel(0);
      setTimeout(() => input.current?.focus(), 0);
    }
    if (!open && d.open) d.close();
  }, [open]);

  // Wait for a short pause in typing before searching.
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 160);
    return () => clearTimeout(t);
  }, [q]);

  const players = useQuery({
    queryKey: ["find-players", term],
    queryFn: () => api<{ players: PlayerT[] }>(`/api/players?search=${encodeURIComponent(term)}`),
    enabled: open && term.length >= 2,
    staleTime: 30_000,
  });

  const pages = useMemo(() => {
    const all = [...main, ...manage, ...extra];
    const s = q.trim().toLowerCase();
    return s ? all.filter((d) => `${d.label} ${d.hint ?? ""}`.toLowerCase().includes(s)) : all;
  }, [q, main, manage, extra]);

  const results: { key: string; to: string; icon: IconName | null; title: string; sub: string; jersey?: string }[] = [
    ...(term.length >= 2 ? (players.data?.players ?? []).slice(0, 8) : []).map((p) => ({
      key: p.id,
      to: `/players/${p.id}`,
      icon: null,
      title: `${p.firstName} ${p.lastName}`,
      sub: [p.primaryPosition, p.gradYear && `Class of ${p.gradYear}`].filter(Boolean).join(" · ") || "Player",
      jersey: initials(`${p.firstName} ${p.lastName}`),
    })),
    ...pages.slice(0, q ? 6 : 12).map((d) => ({ key: d.to, to: d.to, icon: d.icon, title: d.label, sub: d.hint ?? "" })),
  ];
  const pick = Math.min(sel, Math.max(0, results.length - 1));

  const go = (to: string) => {
    onClose();
    nav(to);
  };

  return (
    <dialog
      ref={ref}
      className="quickfind"
      aria-label="Find a player or page"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="qf-input">
        <Icon name="search" />
        <input
          ref={input}
          value={q}
          placeholder="Type a player's name or a page"
          aria-label="Search"
          aria-controls="qf-results"
          aria-activedescendant={results[pick] ? `qf-${pick}` : undefined}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === "Enter" && results[pick]) {
              e.preventDefault();
              go(results[pick].to);
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <ul id="qf-results" className="qf-results" role="listbox" aria-label="Results">
        {term.length >= 2 && players.isFetching && !players.data && <li className="qf-note">Searching players…</li>}
        {term.length >= 2 && players.data && !players.data.players.length && <li className="qf-note">No players named “{term}”.</li>}
        {results.map((r, i) => (
          <li key={r.key} id={`qf-${i}`} role="option" aria-selected={i === pick}>
            <button type="button" onMouseEnter={() => setSel(i)} onClick={() => go(r.to)}>
              {r.icon ? <Icon name={r.icon} /> : <i className="qf-plate">{r.jersey}</i>}
              <span>
                <b>{r.title}</b>
                {r.sub && <small>{r.sub}</small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="qf-foot">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> to move
        </span>
        <span>
          <kbd>Enter</kbd> to open
        </span>
      </p>
    </dialog>
  );
}
