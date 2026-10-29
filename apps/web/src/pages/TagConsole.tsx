/**
 * Tagging console (tablet-first). The scorer logs each pitch in two or three taps; the first tap
 * marks the pitch time on the game clock. With processed video, the clock is the video's position
 * (tagging after the game); without it, a live clock started at first pitch.
 *
 * Shortcuts: b ball · c called strike · s swinging strike · f foul · x in play · h hit by pitch ·
 * m mark time · u undo
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  BATTED_BALL_TYPES,
  type Bases as EngineBases,
  type NewLogEntry,
  type PaOutcome,
  PITCH_TYPES,
  type PitchResult,
  type RunnerMove,
  defaultMoves,
} from "@diamond/shared";
import { type GameDetail, type LogRow, type LogView, api, gameMsToTrack, trackToGameMs } from "../api";
import { Dialog } from "../components/Dialog";
import { RunnerEditor } from "../components/RunnerEditor";
import { Scoreboard } from "../components/Scoreboard";
import { type PlayerHandle, VideoPlayer } from "../components/VideoPlayer";
import { SprayField, StrikeZone, fielderFor } from "../components/Zone";
import { OUTCOME_SHORT, clock, label } from "../format";
import { serverNow, useServerClockSync } from "../serverClock";
import { useSession } from "../session";

const RESULT_BUTTONS: { result: PitchResult; text: string; cls: string; key: string }[] = [
  { result: "ball", text: "Ball", cls: "k-ball", key: "b" },
  { result: "called_strike", text: "Called strike", cls: "k-strike", key: "c" },
  { result: "swinging_strike", text: "Swinging strike", cls: "k-strike", key: "s" },
  { result: "foul", text: "Foul", cls: "k-strike", key: "f" },
  { result: "in_play", text: "In play", cls: "k-play", key: "x" },
  { result: "hit_by_pitch", text: "Hit by pitch", cls: "k-hbp", key: "h" },
];

const IN_PLAY_OUTCOMES: PaOutcome[] = [
  "single",
  "double",
  "triple",
  "home_run",
  "groundout",
  "flyout",
  "lineout",
  "popout",
  "fielders_choice",
  "double_play",
  "sac_fly",
  "sac_bunt",
  "reached_on_error",
  "triple_play",
];

const EVENTS = [
  { type: "stolen_base", text: "Stolen base" },
  { type: "caught_stealing", text: "Caught stealing" },
  { type: "pickoff", text: "Pickoff" },
  { type: "wild_pitch", text: "Wild pitch" },
  { type: "passed_ball", text: "Passed ball" },
  { type: "balk", text: "Balk" },
  { type: "runner_advance_other", text: "Other advance" },
  { type: "runner_out_other", text: "Other out" },
] as const;

type Bases = { 1: string | null; 2: string | null; 3: string | null };

const engineBases = (b: Bases): EngineBases => {
  const out: EngineBases = {};
  for (const k of [1, 2, 3] as const) if (b[k]) out[k] = { playerId: b[k]!, responsiblePitcherId: "", earned: true };
  return out;
};

function eventDefaults(type: string, b: Bases): RunnerMove[] {
  const moves: RunnerMove[] = [];
  const lead = b[3] ? 3 : b[2] ? 2 : b[1] ? 1 : null;
  switch (type) {
    case "stolen_base":
      // Each runner whose next base is free (or being freed) moves up, except stealing home.
      if (b[2] && !b[3]) moves.push({ from: 2, to: 3 });
      if (b[1] && (!b[2] || moves.length)) moves.push({ from: 1, to: 2 });
      break;
    case "caught_stealing":
      if (b[1] && !b[2]) moves.push({ from: 1, to: "out" });
      else if (b[2] && !b[3]) moves.push({ from: 2, to: "out" });
      else if (lead) moves.push({ from: lead, to: "out" });
      break;
    case "pickoff":
    case "runner_out_other":
      if (lead) moves.push({ from: lead, to: "out" });
      break;
    case "wild_pitch":
    case "passed_ball":
    case "balk":
      for (const base of [3, 2, 1] as const) if (b[base]) moves.push({ from: base, to: base === 3 ? "H" : ((base + 1) as 2 | 3) });
      break;
  }
  return moves;
}

/**
 * Game clock for stamping pitches:
 *  - "field": while the game is live, the field server's clock (synced through the platform), so
 *    pitches logged at the ballpark are timed to the moment, not to the delayed stream;
 *  - "video": the position of the game video (tagging after the game, or remotely from the stream);
 *  - "manual": a clock started on the first pitch when there's no video and no field server.
 */
function useGameClock(game: GameDetail) {
  const live = game.game.live?.status === "live" && game.game.live.startedAt ? Date.parse(game.game.live.startedAt) : null;
  // Tag against the center-field camera when there is one (all of its files, back to back).
  const asset =
    game.watch.find((t) => t.angle === "cf") ?? game.watch.find((t) => !t.live) ?? game.watch[0];
  const playerRef = useRef<PlayerHandle>(null);
  const key = `diamond.liveclock.${game.game.id}`;
  const [mode, setMode] = useState<"field" | "video" | "manual">(live ? "field" : asset ? "video" : "manual");
  useEffect(() => {
    if (live && mode === "manual") setMode("field");
  }, [live, mode]);
  const [liveStart, setLiveStart] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(key);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const now = useCallback((): number | null => {
    if (mode === "field" && live) return Math.round(serverNow() - live);
    // A camera that started before game clock 0 shows negative times at its very start; pitches can't be before 0.
    if (mode === "video" && asset && playerRef.current) return Math.max(0, trackToGameMs(asset, playerRef.current.currentTime()));
    if (mode === "manual" && liveStart) return Date.now() - liveStart;
    return null;
  }, [asset, liveStart, live, mode]);
  const startLive = () => {
    const t = Date.now();
    setLiveStart(t);
    try {
      localStorage.setItem(key, String(t));
    } catch {
      /* clock lives only in memory */
    }
  };
  const seekTo = (gameMs: number) => {
    if (asset && playerRef.current) playerRef.current.seek(gameMsToTrack(asset, gameMs));
  };
  return { asset, playerRef, now, liveStart, startLive, seekTo, mode, setMode, live };
}

export function TagConsole({ game }: { game: GameDetail }) {
  const gameId = game.game.id;
  const qc = useQueryClient();
  const { toast } = useSession();
  const logQ = useQuery({ queryKey: ["log", gameId], queryFn: () => api<LogView>(`/api/games/${gameId}/log`) });
  const view = logQ.data;
  const gclock = useGameClock(game);
  useServerClockSync();

  const [mark, setMark] = useState<number | null>(null);
  const [pitchType, setPitchType] = useState<string | null>(null);
  const [velo, setVelo] = useState("");
  const [zone, setZone] = useState<{ x: number; y: number } | null>(null);
  const [inPlay, setInPlay] = useState(false);
  const [eventType, setEventType] = useState<string | null>(null);
  const [subOpen, setSubOpen] = useState(false);
  const [tick, setTick] = useState(0);

  // Refresh the displayed clock a few times a second.
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, []);
  void tick;

  const markNow = useCallback(() => {
    const t = gclock.now();
    setMark(t);
    return t;
  }, [gclock]);
  const ensureMark = useCallback(() => mark ?? markNow(), [mark, markNow]);

  const resetDraft = () => {
    setMark(null);
    setPitchType(null);
    setVelo("");
    setZone(null);
    setInPlay(false);
  };

  const applyView = (v: LogView) => {
    qc.setQueryData(["log", gameId], v);
    qc.invalidateQueries({ queryKey: ["game", gameId] });
    qc.invalidateQueries({ queryKey: ["box", gameId] });
  };

  const post = useMutation({
    mutationFn: (entry: NewLogEntry) => api<{ view: LogView }>(`/api/games/${gameId}/log`, { body: { entry } }),
    onSuccess: (r) => {
      applyView(r.view);
      resetDraft();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const undo = useMutation({
    mutationFn: () => api<{ view: LogView }>(`/api/games/${gameId}/log/undo`, { method: "POST" }),
    onSuccess: (r) => {
      applyView(r.view);
      toast("Last entry removed");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const remove = useMutation({
    mutationFn: (entryId: string) => api<{ view: LogView }>(`/api/log/${entryId}`, { method: "DELETE" }),
    onSuccess: (r) => applyView(r.view),
    onError: (e) => toast((e as Error).message, true),
  });
  const retime = useMutation({
    mutationFn: ({ id, ms }: { id: string; ms: number }) => api(`/api/log/${id}/time`, { method: "PATCH", body: { videoTimeMs: ms } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["log", gameId] });
      toast("Pitch time updated");
    },
    onError: (e) => toast((e as Error).message, true),
  });

  const pitchDetails = (t: number | null) => ({
    pitchType: (pitchType as (typeof PITCH_TYPES)[number] | null) ?? null,
    velocityMph: velo ? Number(velo) : null,
    zoneX: zone?.x ?? null,
    zoneY: zone?.y ?? null,
    videoTimeMs: t,
  });

  const submitResult = (result: PitchResult, outcome?: PaOutcome) => {
    if (post.isPending) return;
    const t = ensureMark();
    if (result === "in_play") {
      setInPlay(true);
      return;
    }
    post.mutate({ kind: "pitch", result, ...(outcome && { outcome }), ...pitchDetails(t) });
  };

  // Keyboard shortcuts for a scorer with a keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea, dialog")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const b = RESULT_BUTTONS.find((x) => x.key === e.key);
      if (b && !inPlay) {
        e.preventDefault();
        submitResult(b.result);
      } else if (e.key === "m") markNow();
      else if (e.key === "u") undo.mutate();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const st = view?.state;
  const names = view?.players ?? {};
  const name = (id: string | null | undefined) => (id ? names[id]?.name ?? "Unknown" : "");

  const currentPaDots = useMemo(() => {
    if (!view || !st) return [];
    const recent: LogRow[] = [];
    for (let i = view.entries.length - 1, n = st.pitchesInPa; i >= 0 && n > 0; i--) {
      const e = view.entries[i]!;
      if (e.kind === "pitch") {
        recent.unshift(e);
        n--;
      }
    }
    return recent
      .filter((e) => e.zoneX !== null && e.zoneY !== null)
      .map((e, i) => ({ x: e.zoneX!, y: e.zoneY!, label: String(i + 1), color: e.type === "ball" ? "#2f9d58" : "#c9861c" }));
  }, [view, st]);

  if (!game.game.lineups) {
    return (
      <div className="empty">
        Set both lineups before logging pitches.
        <div>
          <Link className="btn primary" to={`/games/${game.game.id}/lineups`}>
            Set lineups
          </Link>
        </div>
      </div>
    );
  }
  if (!view) return <p className="muted">Loading the log…</p>;

  const clockNow = gclock.now();
  const batterSide = st?.half === "top" ? "away" : "home";

  return (
    <div className="tagger">
      <div className="stack">
        {(gclock.live || (gclock.asset && gclock.mode !== "manual")) && (
          <div className="chip-row" role="group" aria-label="Time pitches by">
            {gclock.live && (
              <button type="button" className="chip" aria-pressed={gclock.mode === "field"} onClick={() => gclock.setMode("field")}>
                Field clock (at the ballpark)
              </button>
            )}
            {gclock.asset && (
              <button type="button" className="chip" aria-pressed={gclock.mode === "video"} onClick={() => gclock.setMode("video")}>
                Video position (watching remotely)
              </button>
            )}
          </div>
        )}
        {gclock.mode === "field" && gclock.live ? (
          <div className="player">
            <div className="placeholder">
              <div className="stack" style={{ alignItems: "center" }}>
                <span className="pill live">Live</span>
                <span className="num" style={{ fontSize: 34, color: "var(--on-board)" }}>
                  {clock(clockNow)}
                </span>
                <span>
                  Pitches are timed to the field server's clock, so tap as the pitch is thrown. The stream runs several seconds behind, so don't tag from it here.
                </span>
              </div>
            </div>
          </div>
        ) : gclock.asset && gclock.mode === "video" ? (
          <VideoPlayer ref={gclock.playerRef} src={gclock.asset.url} />
        ) : (
          <div className="player">
            <div className="placeholder">
              <div className="stack" style={{ alignItems: "center" }}>
                <strong style={{ color: "var(--on-board)", fontSize: 18 }}>Live tagging without a field server</strong>
                <span>
                  No video and no field server for this game, so pitches are timed with a clock on this device. Start it on the first pitch; when the video is uploaded, set its start time so the clips line up.
                </span>
                {gclock.liveStart ? (
                  <span className="num" style={{ fontSize: 28, color: "var(--on-board)" }}>
                    {clock(clockNow)}
                  </span>
                ) : (
                  <button className="btn primary" type="button" onClick={gclock.startLive}>
                    Start game clock
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        <LogList
          view={view}
          onUndo={() => undo.mutate()}
          onRemove={(id) => {
            if (window.confirm("Remove this entry? Later entries are re-checked; if they no longer make sense the removal is refused.")) remove.mutate(id);
          }}
          onSeek={gclock.asset && gclock.mode === "video" ? gclock.seekTo : undefined}
          onRetime={clockNow !== null ? (id) => retime.mutate({ id, ms: gclock.now()! }) : undefined}
        />
      </div>

      <div className="console">
        {st && (
          <Scoreboard
            away={game.awayTeam.shortName}
            home={game.homeTeam.shortName}
            score={st.score}
            inning={st.inning}
            half={st.half}
            balls={st.balls}
            strikes={st.strikes}
            outs={st.outs}
            bases={{ 1: Boolean(st.bases[1]), 2: Boolean(st.bases[2]), 3: Boolean(st.bases[3]) }}
            matchup={
              <>
                <div>
                  At bat <strong>{name(st.batterId)}</strong>
                  {names[st.batterId]?.bats && ` (${names[st.batterId]!.bats})`}
                </div>
                <div>
                  Pitching <strong>{name(st.pitcherId)}</strong>, {st.pitchCounts[st.pitcherId] ?? 0} pitches
                </div>
              </>
            }
          />
        )}
        {view.error && <div className="notice bad">The log has a problem: {view.error}</div>}

        <div className="block">
          <div className="mark">
            <span>Pitch time</span>
            <span className="clock">{mark !== null ? clock(mark, true) : clockNow !== null ? clock(clockNow, true) : "–"}</span>
            <span className="muted">{mark !== null ? "marked" : "live"}</span>
            <button type="button" className="btn small" style={{ marginLeft: "auto" }} onClick={markNow} disabled={clockNow === null}>
              Mark now
            </button>
            {mark !== null && (
              <button type="button" className="btn small ghost" onClick={() => setMark(null)}>
                Clear
              </button>
            )}
          </div>
          {clockNow === null && <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>Start the game clock or upload video to time pitches. Pitches logged without a time won't get clips until they're timed.</p>}
        </div>

        {!inPlay && (
          <>
            <div className="block">
              <h3>Result</h3>
              <div className="result-grid">
                {RESULT_BUTTONS.map((b) => (
                  <button key={b.result} type="button" className={b.cls} onClick={() => submitResult(b.result)} disabled={post.isPending} aria-keyshortcuts={b.key}>
                    {b.text}
                  </button>
                ))}
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                {st && st.strikes === 2 && (
                  <button type="button" className="btn small" onClick={() => submitResult("swinging_strike", "strikeout_reached")}>
                    Dropped third strike, batter safe
                  </button>
                )}
                <button type="button" className="btn small" onClick={() => post.mutate({ kind: "pa_result", outcome: "intentional_walk", videoTimeMs: gclock.now() })}>
                  Intentional walk
                </button>
              </div>
            </div>
            <div className="block">
              <h3>Pitch type and speed (optional)</h3>
              <div className="chip-row" role="group" aria-label="Pitch type">
                {PITCH_TYPES.filter((t) => t !== "other" && t !== "knuckleball").map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="chip"
                    aria-pressed={pitchType === t}
                    onClick={() => {
                      ensureMark();
                      setPitchType(pitchType === t ? null : t);
                    }}
                  >
                    {label(t)}
                  </button>
                ))}
              </div>
              <div className="row" style={{ marginTop: 10, alignItems: "flex-start" }}>
                <label className="field" style={{ width: 110 }}>
                  <span>Speed (mph)</span>
                  <input inputMode="decimal" value={velo} onChange={(e) => setVelo(e.target.value.replace(/[^\d.]/g, ""))} onFocus={() => ensureMark()} />
                </label>
                <div className="stack" style={{ gap: 4 }}>
                  <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
                    Location (catcher's view)
                  </span>
                  <StrikeZone
                    value={zone}
                    size={0.75}
                    dots={currentPaDots}
                    onChange={(v) => {
                      ensureMark();
                      setZone(v);
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="block">
              <h3>Between pitches</h3>
              <div className="events-row">
                {EVENTS.map((ev) => (
                  <button key={ev.type} type="button" className="btn small" onClick={() => setEventType(ev.type)} disabled={!st || (!st.bases[1] && !st.bases[2] && !st.bases[3])}>
                    {ev.text}
                  </button>
                ))}
                <button type="button" className="btn small" onClick={() => setSubOpen(true)}>
                  Substitution
                </button>
              </div>
            </div>
          </>
        )}

        {inPlay && st && (
          <InPlayPanel
            state={st}
            names={names}
            batterName={name(st.batterId)}
            busy={post.isPending}
            now={gclock.now}
            onCancel={() => setInPlay(false)}
            onSave={(d) =>
              post.mutate({
                kind: "pitch",
                result: "in_play",
                ...pitchDetails(mark),
                outcome: d.outcome,
                moves: d.moves,
                battedBallType: d.battedBallType as (typeof BATTED_BALL_TYPES)[number] | null,
                sprayAngle: d.spray?.angle ?? null,
                sprayDistanceFt: d.spray?.ft ?? null,
                fielderIds: d.fielderIds,
                playEndMs: d.playEndMs,
              })
            }
          />
        )}
      </div>

      {st && eventType && (
        <EventDialog
          type={eventType}
          state={st}
          names={names}
          onClose={() => setEventType(null)}
          onSave={(moves) => {
            post.mutate({ kind: "event", type: eventType as never, moves, videoTimeMs: gclock.now() });
            setEventType(null);
          }}
        />
      )}
      {st && (
        <SubDialog
          open={subOpen}
          game={game}
          state={st}
          names={names}
          defaultSide={batterSide}
          onClose={() => setSubOpen(false)}
          onSave={(entry) => {
            post.mutate(entry);
            setSubOpen(false);
          }}
        />
      )}
    </div>
  );
}

function InPlayPanel({
  state,
  names,
  batterName,
  busy,
  now,
  onCancel,
  onSave,
}: {
  state: NonNullable<LogView["state"]>;
  names: LogView["players"];
  batterName: string;
  busy: boolean;
  now: () => number | null;
  onCancel: () => void;
  onSave: (d: { outcome: PaOutcome; moves: RunnerMove[]; battedBallType: string | null; spray: { angle: number; ft: number } | null; fielderIds: string[]; playEndMs: number | null }) => void;
}) {
  const [outcome, setOutcome] = useState<PaOutcome | null>(null);
  const [moves, setMoves] = useState<RunnerMove[]>([]);
  const [bbt, setBbt] = useState<string | null>(null);
  const [spray, setSpray] = useState<{ angle: number; ft: number } | null>(null);
  const [fielders, setFielders] = useState<string[]>([]);
  const [playEnd, setPlayEnd] = useState<number | null>(null);

  const choose = (o: PaOutcome) => {
    setOutcome(o);
    setMoves(defaultMoves(o, engineBases(state.bases)));
    if (!bbt) {
      if (o === "groundout" || o === "double_play" || o === "fielders_choice") setBbt("ground_ball");
      else if (o === "flyout" || o === "sac_fly" || o === "home_run") setBbt("fly_ball");
      else if (o === "popout") setBbt("popup");
      else if (o === "lineout") setBbt("line_drive");
      else if (o === "sac_bunt") setBbt("bunt");
    }
  };
  const positions = Object.entries(state.fielders);
  const pickSpray = (v: { angle: number; ft: number }) => {
    setSpray(v);
    const pos = fielderFor(v.angle, v.ft, bbt);
    const id = state.fielders[pos];
    if (id) setFielders([id]);
  };
  const batterPlaced = moves.some((m) => m.from === "B");

  return (
    <div className="block stack">
      <div className="row">
        <h3 style={{ margin: 0 }}>Ball in play</h3>
        <button type="button" className="btn small ghost" style={{ marginLeft: "auto" }} onClick={onCancel}>
          Back
        </button>
      </div>
      <div className="outcome-grid" role="group" aria-label="Outcome">
        {IN_PLAY_OUTCOMES.map((o) => (
          <button key={o} type="button" aria-pressed={outcome === o} onClick={() => choose(o)}>
            {label(o)}
          </button>
        ))}
      </div>
      <div className="chip-row" role="group" aria-label="Batted ball type">
        {BATTED_BALL_TYPES.map((t) => (
          <button key={t} type="button" className="chip" aria-pressed={bbt === t} onClick={() => setBbt(bbt === t ? null : t)}>
            {label(t)}
          </button>
        ))}
      </div>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div>
          <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
            Where it went
          </span>
          <SprayField value={spray} onChange={pickSpray} />
        </div>
        <div className="stack">
          <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
            Fielded by
          </span>
          <div className="chip-row">
            {positions.map(([pos, id]) => (
              <button
                key={pos}
                type="button"
                className="chip"
                aria-pressed={fielders.includes(id)}
                title={names[id]?.name}
                onClick={() => setFielders(fielders.includes(id) ? fielders.filter((f) => f !== id) : [...fielders, id])}
              >
                {pos}
              </button>
            ))}
          </div>
          <button type="button" className="btn small" onClick={() => setPlayEnd(now())} disabled={now() === null}>
            {playEnd !== null ? `Play ended at ${clock(playEnd, true)}` : "Mark end of play"}
          </button>
        </div>
      </div>
      {outcome && (
        <>
          <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
            Where everyone ended up
          </span>
          <RunnerEditor bases={state.bases} batterName={batterName} includeBatter moves={moves} onChange={setMoves} names={names} />
        </>
      )}
      <button
        type="button"
        className="btn primary"
        style={{ minHeight: 48, justifyContent: "center" }}
        disabled={!outcome || !batterPlaced || busy}
        onClick={() => outcome && onSave({ outcome, moves, battedBallType: bbt, spray, fielderIds: fielders, playEndMs: playEnd })}
      >
        {outcome ? `Save ${label(outcome).toLowerCase()}` : "Choose an outcome"}
      </button>
    </div>
  );
}

function EventDialog({
  type,
  state,
  names,
  onClose,
  onSave,
}: {
  type: string;
  state: NonNullable<LogView["state"]>;
  names: LogView["players"];
  onClose: () => void;
  onSave: (moves: RunnerMove[]) => void;
}) {
  const [moves, setMoves] = useState<RunnerMove[]>(() => eventDefaults(type, state.bases));
  const title = EVENTS.find((e) => e.type === type)?.text ?? label(type);
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!moves.length} onClick={() => onSave(moves)}>
            Save {title.toLowerCase()}
          </button>
        </>
      }
    >
      <p className="muted" style={{ margin: 0 }}>
        Check where each runner ended up. The count stays as it is.
      </p>
      <RunnerEditor bases={state.bases} includeBatter={false} moves={moves} onChange={setMoves} names={names} />
    </Dialog>
  );
}

function SubDialog({
  open,
  game,
  state,
  names,
  defaultSide,
  onClose,
  onSave,
}: {
  open: boolean;
  game: GameDetail;
  state: NonNullable<LogView["state"]>;
  names: LogView["players"];
  defaultSide: "away" | "home";
  onClose: () => void;
  onSave: (e: NewLogEntry) => void;
}) {
  const [kind, setKind] = useState<"hitter" | "runner" | "pitcher" | "position">("hitter");
  const fieldingSide = defaultSide === "away" ? "home" : "away";
  const [side, setSide] = useState<"away" | "home">(defaultSide);
  const [slot, setSlot] = useState(state.battingIndex[defaultSide]);
  const [playerId, setPlayerId] = useState("");
  const [position, setPosition] = useState("");
  const [base, setBase] = useState<1 | 2 | 3>(1);

  useEffect(() => {
    if (!open) return;
    const s = kind === "pitcher" ? fieldingSide : kind === "position" ? fieldingSide : defaultSide;
    setSide(s);
    setSlot(state.battingIndex[s]);
    setPlayerId("");
    setPosition("");
  }, [open, kind, defaultSide, fieldingSide, state.battingIndex]);

  const roster = game.rosters[side];
  const lineup = state.lineups[side];
  const runnerSlot = (b: 1 | 2 | 3) => lineup.findIndex((l) => l.playerId === state.bases[b]);

  const build = (): NewLogEntry | null => {
    if (!playerId) return null;
    if (kind === "pitcher") {
      const inLineup = lineup.findIndex((l) => l.position === "P");
      return { kind: "event", type: "pitching_change", team: side, playerId, ...(inLineup >= 0 && { slot: inLineup, position: "P" }) };
    }
    if (kind === "runner") {
      const s = runnerSlot(base);
      return { kind: "event", type: "substitution", team: side, playerId, replaceRunnerOn: base, ...(s >= 0 && { slot: s }) };
    }
    if (kind === "position") {
      return { kind: "event", type: "substitution", team: side, playerId, position: position as never };
    }
    return { kind: "event", type: "substitution", team: side, slot, playerId, ...(position && { position: position as never }) };
  };
  const entry = build();

  return (
    <Dialog
      open={open}
      title="Substitution"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!entry} onClick={() => entry && onSave(entry)}>
            Save substitution
          </button>
        </>
      }
    >
      <div className="chip-row" role="group" aria-label="Kind of substitution">
        <button type="button" className="chip" aria-pressed={kind === "hitter"} onClick={() => setKind("hitter")}>
          Pinch hitter or new player
        </button>
        <button type="button" className="chip" aria-pressed={kind === "runner"} onClick={() => setKind("runner")}>
          Pinch runner
        </button>
        <button type="button" className="chip" aria-pressed={kind === "pitcher"} onClick={() => setKind("pitcher")}>
          Pitching change
        </button>
        <button type="button" className="chip" aria-pressed={kind === "position"} onClick={() => setKind("position")}>
          Position change
        </button>
      </div>
      <label className="field">
        <span>Team</span>
        <select value={side} onChange={(e) => setSide(e.target.value as "away" | "home")}>
          <option value="away">{game.awayTeam.name}</option>
          <option value="home">{game.homeTeam.name}</option>
        </select>
      </label>
      {kind === "hitter" && (
        <label className="field">
          <span>Replaces</span>
          <select value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
            {lineup.map((l, i) => (
              <option key={i} value={i}>
                {i + 1}. {names[l.playerId]?.name ?? "?"} ({l.position})
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "runner" && (
        <label className="field">
          <span>Runs for</span>
          <select value={base} onChange={(e) => setBase(Number(e.target.value) as 1 | 2 | 3)}>
            {([1, 2, 3] as const)
              .filter((b) => state.bases[b])
              .map((b) => (
                <option key={b} value={b}>
                  {names[state.bases[b]!]?.name} on {b === 1 ? "first" : b === 2 ? "second" : "third"}
                </option>
              ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>{kind === "position" ? "Player moving" : "New player"}</span>
        <select value={playerId} onChange={(e) => setPlayerId(e.target.value)}>
          <option value="">Choose…</option>
          {(kind === "position" ? lineup.map((l) => ({ id: l.playerId, name: names[l.playerId]?.name ?? "?", jersey: null as string | null })) : roster).map((p) => (
            <option key={p.id} value={p.id}>
              {p.jersey ? `#${p.jersey} ` : ""}
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {(kind === "hitter" || kind === "position") && (
        <label className="field">
          <span>Position {kind === "hitter" && "(if changing)"}</span>
          <select value={position} onChange={(e) => setPosition(e.target.value)}>
            <option value="">{kind === "hitter" ? "Same as the player replaced" : "Choose…"}</option>
            {["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "DH", "P"].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}

function LogList({
  view,
  onUndo,
  onRemove,
  onSeek,
  onRetime,
}: {
  view: LogView;
  onUndo: () => void;
  onRemove: (id: string) => void;
  onSeek?: (ms: number) => void;
  onRetime?: (id: string) => void;
}) {
  const names = view.players;
  const paByEnd = new Map((view.plateAppearances ?? []).map((p) => [p.endEntryId, p]));
  const issues = new Map(view.timingIssues.map((i) => [i.entryId, i]));
  const describe = (e: LogRow) => {
    if (e.kind === "pitch") {
      const bits = [label(e.type)];
      if (e.pitchType) bits.push(label(e.pitchType));
      if (e.velocityMph) bits.push(`${Math.round(e.velocityMph)} mph`);
      return bits.join(", ");
    }
    if (e.kind === "pa_result") return label(e.outcome);
    if (e.type === "substitution" || e.type === "pitching_change") return `${label(e.type)}: ${names[e.playerId ?? ""]?.name ?? ""}`;
    return label(e.type);
  };
  const rows = [...view.entries].reverse().slice(0, 150);
  return (
    <div className="panel">
      <div className="row" style={{ marginBottom: 8 }}>
        <h3>Log</h3>
        <span className="muted" style={{ fontSize: 13 }}>
          {view.entries.filter((e) => e.kind === "pitch").length} pitches
        </span>
        {issues.size > 0 && <span className="status working">{issues.size} need a time check</span>}
        <button type="button" className="btn small" style={{ marginLeft: "auto" }} onClick={onUndo} disabled={!view.entries.length} aria-keyshortcuts="u">
          Undo last
        </button>
      </div>
      {!rows.length ? (
        <p className="muted" style={{ margin: 0 }}>Nothing logged yet. The first pitch starts the game.</p>
      ) : (
        <ul className="loglist">
          {rows.map((e) => {
            const pa = paByEnd.get(e.id);
            const issue = issues.get(e.id);
            return (
              <li key={e.id} className={pa ? "pa-end" : undefined}>
                <span className="when">
                  {e.videoTimeMs !== null && onSeek ? (
                    <button type="button" className="btn ghost small" style={{ padding: 0 }} onClick={() => onSeek(e.videoTimeMs!)} title="Jump the video here">
                      {clock(e.videoTimeMs)}
                    </button>
                  ) : (
                    clock(e.videoTimeMs)
                  )}
                </span>
                <span>
                  {describe(e)}
                  {pa && (
                    <b>
                      {" "}
                      · {names[pa.batterId]?.name}: {pa.outcome ? OUTCOME_SHORT[pa.outcome] ?? label(pa.outcome) : "inning ended"}
                      {pa.rbi > 0 && `, ${pa.rbi} RBI`}
                    </b>
                  )}
                  {issue && <span className="status working" style={{ marginLeft: 6 }}>{issue.detail}</span>}
                </span>
                <span className="row" style={{ gap: 4 }}>
                  {onRetime && e.kind === "pitch" && (
                    <button type="button" className="btn small ghost" onClick={() => onRetime(e.id)} title="Set this pitch's time to the current video position">
                      Set time
                    </button>
                  )}
                  <button type="button" className="btn small ghost danger" onClick={() => onRemove(e.id)} aria-label="Remove entry">
                    ×
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
