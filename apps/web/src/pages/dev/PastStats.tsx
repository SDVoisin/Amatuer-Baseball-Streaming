/**
 * Past stats: last seasons' GameChanger team stats, pasted in and kept as a reference for staff.
 * Copy the table from the GameChanger stats page (or open its CSV export and copy everything),
 * paste, check who each line is, and save. Rows linked to players also show on their profiles.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { type ParsedStatSheet, STAT_SHEET_KINDS, type StatColumn, parseStatSheet, statColumnHelp, statNumber } from "@diamond/shared";
import { api } from "../../api";
import { Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { useSession } from "../../session";
import { PlayerSelect, useRoster } from "./common";

interface SheetSummary {
  id: string;
  title: string;
  teamName: string;
  seasonLabel: string;
  kind: string;
  source: string;
  createdAt: string;
  players: number;
  linked: number;
}
interface SheetRow {
  id: string;
  position: number;
  playerId: string | null;
  playerName: string | null;
  name: string;
  jersey: string | null;
  values: string[];
  total: boolean;
}
interface SheetDetail {
  sheet: { id: string; title: string; teamName: string; seasonLabel: string; kind: string; notes: string | null; columns: StatColumn[]; createdAt: string };
  rows: SheetRow[];
}
type Match = { playerId: string; name: string } | null;

const KIND_LABEL: Record<string, string> = Object.fromEntries(STAT_SHEET_KINDS.map((k) => [k.key, k.label]));
/** Last season: this year's once summer's over, otherwise last year's. */
const lastSeason = () => String(new Date().getMonth() >= 8 ? new Date().getFullYear() : new Date().getFullYear() - 1);

export function PastStatsPage() {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["stat-sheets"], queryFn: () => api<{ sheets: SheetSummary[] }>("/api/stat-sheets") });
  const seasons = useMemo(() => {
    const by = new Map<string, SheetSummary[]>();
    for (const s of q.data?.sheets ?? []) by.set(s.seasonLabel, [...(by.get(s.seasonLabel) ?? []), s]);
    return [...by.entries()];
  }, [q.data]);
  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 680 }}>
          Past seasons' team stats from GameChanger, kept as a reference. Lines that match a player also show on that player's profile.
        </p>
        <div className="actions">
          <button className="btn primary" type="button" onClick={() => setOpen(true)}>
            <Icon name="plus" size={18} />
            Paste a stat sheet
          </button>
        </div>
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.data && !q.data.sheets.length && (
        <div className="empty">
          No stat sheets yet. Copy a team's stats table from GameChanger and paste it here.
          <div>
            <button className="btn primary" type="button" onClick={() => setOpen(true)}>
              Paste the first sheet
            </button>
          </div>
        </div>
      )}
      {seasons.map(([season, sheets]) => (
        <section key={season} className="section">
          <h2>{season}</h2>
          <ul className="sheet-cards">
            {sheets.map((s) => (
              <li key={s.id}>
                <Link to={`/dev/stats/${s.id}`} className="sheet-card">
                  <span className="sheet-kind">{KIND_LABEL[s.kind] ?? s.kind}</span>
                  <b>{s.title}</b>
                  <small className="muted">
                    {s.teamName}, {s.players} players{s.linked < s.players ? `, ${s.players - s.linked} not linked to a profile` : ""}
                  </small>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <PasteSheetDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function PasteSheetDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useSession();
  const roster = useRoster();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [meta, setMeta] = useState({ teamName: "", seasonLabel: lastSeason(), kind: "", notes: "" });
  const [links, setLinks] = useState<Record<number, string>>({});
  const parsed: ParsedStatSheet | null = useMemo(() => (text.trim() ? parseStatSheet(text) : null), [text]);
  const people = useMemo(() => parsed?.rows.map((r) => ({ name: r.name, first: r.first, last: r.last, jersey: r.jersey })) ?? [], [parsed]);
  const matches = useQuery({
    queryKey: ["stat-sheet-match", people],
    queryFn: () => api<{ matches: Match[] }>("/api/stat-sheets/match", { body: { rows: people } }),
    enabled: open && people.length > 0,
  });
  const reset = () => {
    setText("");
    setLinks({});
    setMeta((m) => ({ ...m, kind: "", notes: "" }));
  };
  const save = useMutation({
    mutationFn: () =>
      api<{ sheet: { id: string } }>("/api/stat-sheets", {
        body: {
          teamName: meta.teamName,
          seasonLabel: meta.seasonLabel,
          kind: meta.kind || parsed!.kind,
          notes: meta.notes || null,
          columns: parsed!.columns,
          rows: parsed!.rows.map((r, i) => ({
            name: r.name,
            jersey: r.jersey,
            values: r.values,
            total: r.total,
            playerId: r.total ? null : links[i] || matches.data?.matches[i]?.playerId || null,
          })),
        },
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["stat-sheets"] });
      toast("Stat sheet saved");
      reset();
      onClose();
      nav(`/dev/stats/${r.sheet.id}`);
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const teams = [...new Set((roster.data?.teams ?? []).map((t) => t.name))];
  const players = parsed?.rows.filter((r) => !r.total) ?? [];
  const matched = parsed ? parsed.rows.filter((r, i) => !r.total && (links[i] || matches.data?.matches[i])).length : 0;
  const ok = parsed && meta.teamName.trim() && meta.seasonLabel.trim() && !save.isPending;
  const loadFile = async (f: File | undefined) => {
    if (f) setText(await f.text());
  };

  return (
    <Dialog
      open={open}
      wide
      title="Paste a stat sheet"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          {parsed && (
            <button className="btn" type="button" onClick={reset}>
              Start over
            </button>
          )}
          <button className="btn primary" type="button" disabled={!ok} onClick={() => save.mutate()}>
            Save sheet
          </button>
        </>
      }
    >
      {!parsed ? (
        <div className="stack">
          <ol className="howto">
            <li>
              In GameChanger on a computer, open the team, then <b>Stats</b>, and pick Batting, Pitching or Fielding.
            </li>
            <li>Select the whole table from the first heading to the last row, and copy it (Ctrl C, or ⌘ C on a Mac).</li>
            <li>Paste it in the box below. A CSV export opened in Excel or Google Sheets works too: copy everything, or choose the file.</li>
          </ol>
          <textarea
            className="paste-box"
            rows={9}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={"Paste here. For example:\nPlayer\tGP\tPA\tAB\tAVG\tOBP\nJake Smith #12\t20\t71\t60\t.317\t.410"}
            aria-label="Pasted stat table"
          />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" type="button" onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={18} />
              Choose a CSV file
            </button>
            <input ref={fileRef} className="sr-only" type="file" accept=".csv,.tsv,.txt,text/csv" onChange={(e) => loadFile(e.target.files?.[0])} />
            {text.trim() && <span className="error-text">That doesn't look like a stat table. Include the row of column headings (Player, GP, AB…).</span>}
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="grid-4">
            <label className="field">
              <span>Team</span>
              <input list="sheet-teams" value={meta.teamName} onChange={(e) => setMeta({ ...meta, teamName: e.target.value })} placeholder="17U" autoFocus />
              <datalist id="sheet-teams">
                {teams.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
            <label className="field">
              <span>Season</span>
              <input value={meta.seasonLabel} onChange={(e) => setMeta({ ...meta, seasonLabel: e.target.value })} />
            </label>
            <label className="field">
              <span>Stats</span>
              <select value={meta.kind || parsed.kind} onChange={(e) => setMeta({ ...meta, kind: e.target.value })}>
                {STAT_SHEET_KINDS.map((k) => (
                  <option key={k.key} value={k.key}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Notes (optional)</span>
              <input value={meta.notes} onChange={(e) => setMeta({ ...meta, notes: e.target.value })} placeholder="Summer, all games" />
            </label>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            {players.length} players and {parsed.columns.length} columns read. {matches.isLoading ? "Matching names…" : `${matched} of ${players.length} matched to a player in the system.`}
            {matched < players.length && !matches.isLoading && " Choose the others below, or leave them; the stats are kept either way."}
          </p>
          <div className="table-scroll sheet-preview">
            <table className="stats">
              <thead>
                <tr>
                  <th className="text">Name on the sheet</th>
                  <th className="text">Player in the system</th>
                  {parsed.columns.slice(0, 8).map((c, i) => (
                    <th key={i}>{c.label}</th>
                  ))}
                  {parsed.columns.length > 8 && <th className="muted">+{parsed.columns.length - 8} more</th>}
                </tr>
              </thead>
              <tbody>
                {parsed.rows.map((r, i) => {
                  const m = matches.data?.matches[i];
                  return (
                    <tr key={i} className={r.total ? "total-row" : undefined}>
                      <td className="text">
                        {r.jersey && <span className="muted">#{r.jersey} </span>}
                        {r.name}
                      </td>
                      <td className="text">
                        {r.total ? (
                          <span className="muted">Team line</span>
                        ) : m && !links[i] ? (
                          <span className="linked">
                            <Icon name="account" size={14} /> {m.name}
                          </span>
                        ) : (
                          <PlayerSelect roster={roster.data} value={links[i] ?? ""} onChange={(v) => setLinks({ ...links, [i]: v })} />
                        )}
                      </td>
                      {r.values.slice(0, 8).map((v, j) => (
                        <td key={j}>{v}</td>
                      ))}
                      {parsed.columns.length > 8 && <td />}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Sort a sheet's rows by a column; the totals line stays at the bottom. */
function sortRows(rows: SheetRow[], col: number | null, desc: boolean) {
  const players = rows.filter((r) => !r.total);
  const totals = rows.filter((r) => r.total);
  if (col === null) return [...players, ...totals];
  const sorted = players.slice().sort((a, b) => {
    const [x, y] = [statNumber(a.values[col] ?? ""), statNumber(b.values[col] ?? "")];
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return desc ? y - x : x - y;
  });
  return [...sorted, ...totals];
}

export function StatSheetPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useSession();
  const roster = useRoster();
  const q = useQuery({ queryKey: ["stat-sheet", id], queryFn: () => api<SheetDetail>(`/api/stat-sheets/${id}`) });
  const [sort, setSort] = useState<{ col: number | null; desc: boolean }>({ col: null, desc: true });
  const [find, setFind] = useState("");
  const [editing, setEditing] = useState(false);
  const link = useMutation({
    mutationFn: ({ rowId, playerId }: { rowId: string; playerId: string | null }) => api(`/api/stat-sheet-rows/${rowId}`, { method: "PATCH", body: { playerId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["stat-sheet", id] });
      qc.invalidateQueries({ queryKey: ["stat-sheets"] });
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const del = useMutation({
    mutationFn: () => api(`/api/stat-sheets/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["stat-sheets"] });
      toast("Stat sheet deleted");
      nav("/dev/stats");
    },
  });
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const { sheet, rows } = q.data;
  const cols = sheet.columns;
  const pitching = sheet.kind === "pitching";
  // A group row only helps when the sheet mixes batting, pitching and fielding.
  const hasGroups = new Set(cols.map((c) => c.group)).size > 1;
  const groups: { name: string | null; span: number }[] = [];
  for (const c of cols) {
    const last = groups.at(-1);
    if (last && last.name === c.group) last.span++;
    else groups.push({ name: c.group, span: 1 });
  }
  const needle = find.trim().toLowerCase();
  const shown = sortRows(rows, sort.col, sort.desc).filter((r) => !needle || r.total || `${r.name} ${r.playerName ?? ""}`.toLowerCase().includes(needle));
  const unlinked = rows.filter((r) => !r.total && !r.playerId).length;
  const sortBy = (i: number) => setSort((s) => (s.col === i ? { col: i, desc: !s.desc } : { col: i, desc: true }));

  return (
    <>
      <p style={{ margin: "0 0 8px" }}>
        <Link to="/dev/stats">All past stats</Link>
      </p>
      <div className="page-head">
        <div>
          <h2 style={{ margin: 0 }}>{sheet.title}</h2>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            {sheet.teamName}, {sheet.seasonLabel}, {KIND_LABEL[sheet.kind]?.toLowerCase()}
            {sheet.notes ? `. ${sheet.notes}` : ""}
          </p>
        </div>
        <div className="actions">
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a name" aria-label="Find a name" />
          <button className="btn" type="button" onClick={() => setEditing(true)}>
            Edit details
          </button>
        </div>
      </div>
      {unlinked > 0 && (
        <p className="muted" style={{ fontSize: 14 }}>
          {unlinked} {unlinked === 1 ? "line isn't" : "lines aren't"} linked to a player yet. Choose who it is in the Player column to show it on their profile.
        </p>
      )}
      <div className="table-scroll stat-sheet">
        <table className="stats">
          <thead>
            {hasGroups && (
              <tr className="group-row">
                <th className="sticky-col" />
                {groups.map((g, i) => (
                  <th key={i} colSpan={g.span} className="text">
                    {g.name ?? ""}
                  </th>
                ))}
              </tr>
            )}
            <tr>
              <th className="text sticky-col">Player</th>
              {cols.map((c, i) => {
                const help = statColumnHelp(c.label, pitching || c.group === "Pitching");
                return (
                  <th key={i} title={help} aria-sort={sort.col === i ? (sort.desc ? "descending" : "ascending") : undefined}>
                    <button type="button" className="th-sort" onClick={() => sortBy(i)}>
                      {c.label}
                      {sort.col === i ? (sort.desc ? " ▾" : " ▴") : ""}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={r.total ? "total-row" : undefined}>
                <th className="text sticky-col" scope="row">
                  {r.total ? (
                    "Team totals"
                  ) : r.playerId ? (
                    <span className="sheet-name">
                      <Link to={`/players/${r.playerId}`}>{r.playerName}</Link>
                      {r.jersey && <small className="muted"> #{r.jersey}</small>}
                      {r.playerName && r.playerName.toLowerCase() !== r.name.toLowerCase() && <small className="muted">as {r.name}</small>}
                      <button className="btn small ghost" type="button" onClick={() => link.mutate({ rowId: r.id, playerId: null })} title="Unlink" aria-label={`Unlink ${r.name}`}>
                        <Icon name="close" size={14} />
                      </button>
                    </span>
                  ) : (
                    <span className="sheet-name">
                      <span>
                        {r.name}
                        {r.jersey && <small className="muted"> #{r.jersey}</small>}
                      </span>
                      <PlayerSelect roster={roster.data} value="" onChange={(v) => v && link.mutate({ rowId: r.id, playerId: v })} />
                    </span>
                  )}
                </th>
                {r.values.map((v, i) => (
                  <td key={i}>{v || "–"}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Click a column heading to sort, and point at it to see what it means. Values are kept exactly as GameChanger showed them.
      </p>
      <EditSheetDialog open={editing} onClose={() => setEditing(false)} sheet={sheet} onDelete={() => window.confirm(`Delete "${sheet.title}"? This can't be undone.`) && del.mutate()} />
    </>
  );
}

function EditSheetDialog({ open, onClose, sheet, onDelete }: { open: boolean; onClose: () => void; sheet: SheetDetail["sheet"]; onDelete: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [f, setF] = useState({ title: sheet.title, teamName: sheet.teamName, seasonLabel: sheet.seasonLabel, kind: sheet.kind, notes: sheet.notes ?? "" });
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setF({ title: sheet.title, teamName: sheet.teamName, seasonLabel: sheet.seasonLabel, kind: sheet.kind, notes: sheet.notes ?? "" });
  }
  const save = useMutation({
    mutationFn: () => api(`/api/stat-sheets/${sheet.id}`, { method: "PATCH", body: { ...f, notes: f.notes || null } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["stat-sheet", sheet.id] });
      qc.invalidateQueries({ queryKey: ["stat-sheets"] });
      toast("Saved");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={open}
      title="Edit stat sheet"
      onClose={onClose}
      footer={
        <>
          <button className="btn danger" type="button" onClick={onDelete} style={{ marginRight: "auto" }}>
            Delete sheet
          </button>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!f.title.trim() || !f.teamName.trim() || !f.seasonLabel.trim()} onClick={() => save.mutate()}>
            Save
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Title</span>
          <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Team</span>
            <input value={f.teamName} onChange={(e) => setF({ ...f, teamName: e.target.value })} />
          </label>
          <label className="field">
            <span>Season</span>
            <input value={f.seasonLabel} onChange={(e) => setF({ ...f, seasonLabel: e.target.value })} />
          </label>
        </div>
        <label className="field">
          <span>Stats</span>
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {STAT_SHEET_KINDS.map((k) => (
              <option key={k.key} value={k.key}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Notes</span>
          <input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </label>
      </div>
    </Dialog>
  );
}

/** On a player's profile: their lines from every past stat sheet. Staff only. */
export function PastStatLines({ playerId }: { playerId: string }) {
  const q = useQuery({
    queryKey: ["player-stat-sheets", playerId],
    queryFn: () => api<{ lines: { sheet: { id: string; title: string; seasonLabel: string; kind: string; columns: StatColumn[] }; rowId: string; values: string[] }[] }>(`/api/players/${playerId}/stat-sheets`),
  });
  if (!q.data?.lines.length) return null;
  return (
    <section className="section">
      <h2>Past seasons from GameChanger</h2>
      <div className="stack">
        {q.data.lines.map((l) => (
          <div key={l.rowId} className="panel past-line">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <h3 style={{ margin: 0 }}>{l.sheet.title}</h3>
              <Link to={`/dev/stats/${l.sheet.id}`} style={{ fontSize: 14 }}>
                Whole team
              </Link>
            </div>
            <div className="table-scroll">
              <table className="stats">
                <thead>
                  <tr>
                    {l.sheet.columns.map((c, i) => (
                      <th key={i} title={statColumnHelp(c.label, l.sheet.kind === "pitching" || c.group === "Pitching")}>
                        {c.group && l.sheet.kind === "mixed" ? <small className="muted">{c.group[0]} </small> : null}
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {l.values.map((v, i) => (
                      <td key={i}>{v || "–"}</td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
