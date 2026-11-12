/**
 * Compare two videos side by side: last season's swing against this week's, a cage swing against a
 * game at-bat, or two players. Each side has its own scrubber, frame steps and mirror. Mark the same
 * moment on both (load, foot strike, contact) and they play, step and scrub together from there, in
 * slow motion down to 0.1×. Side by side, stacked, or overlaid with the top video see-through.
 *
 * The page address holds both videos (?a=up:<id>&b=clip:<id>), so a comparison can be sent to
 * another coach as a link.
 * Keyboard: space play/pause both · , and . step one frame · m go to the marks · 0–3 speed · l link.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Hls from "hls.js";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { DEV_VIDEO_KINDS } from "@diamond/shared";
import { type Clip, type PlayerT, api, qs } from "../api";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { type DevVideo, formatDay } from "../dev/types";
import { useSession } from "../session";
import { Thumb, usePlayerUploads } from "./PlayerUploads";

const SPEEDS = [0.1, 0.25, 0.5, 1] as const;
const KIND_LABEL = Object.fromEntries(DEV_VIDEO_KINDS.map((k) => [k.key, k.label]));
type Slot = "a" | "b";
type Layout = "side" | "stack" | "overlay";

/** One side of the comparison, resolved to something playable. */
interface Source {
  ref: string; // up:<id> or clip:<id>
  title: string;
  sub: string;
  url: string;
  start: number; // seconds into the stream where this video begins
  end: number;
  fps: number;
  /** Saved key moment, seconds from `start` (uploads only). */
  mark: number | null;
  uploadId: string | null;
}

function useSource(ref: string | null) {
  return useQuery({
    queryKey: ["compare-source", ref],
    enabled: Boolean(ref),
    staleTime: 60_000,
    queryFn: async (): Promise<Source> => {
      const [type, id] = ref!.split(":");
      if (type === "up") {
        const { video } = await api<{ video: DevVideo }>(`/api/dev-videos/${id}`);
        if (!video.playback) throw new Error("This video is still processing.");
        const dur = (video.durationMs ?? 0) / 1000;
        return {
          ref: ref!,
          title: video.title,
          sub: `${KIND_LABEL[video.kind] ?? ""}, ${formatDay(video.recordedOn, { month: "short", day: "numeric", year: "numeric" })}`,
          url: video.playback.url,
          start: 0,
          end: dur,
          fps: video.fps && video.fps > 1 ? video.fps : 30,
          mark: video.markMs === null ? null : video.markMs / 1000,
          uploadId: video.id,
        };
      }
      const r = await api<{ clip: { title: string }; sources: Clip["sources"] }>(`/api/clips/${id}`);
      const src = r.sources[0];
      if (!src) throw new Error("This at-bat has no video.");
      return {
        ref: ref!,
        title: r.clip.title,
        sub: "Game video",
        url: src.url,
        start: src.startOffsetSec,
        end: src.startOffsetSec + src.durationSec,
        fps: 30,
        mark: null,
        uploadId: null,
      };
    },
  });
}

/** Attach an HLS stream to a <video> and park it at `start`. */
function useHls(video: RefObject<HTMLVideoElement | null>, url: string | undefined, start: number) {
  const [ready, setReady] = useState(false);
  const key = url?.replace(/^\/media\/[^/]+\//, "/media/");
  const urlRef = useRef(url);
  urlRef.current = url;
  useEffect(() => {
    const v = video.current;
    const src = urlRef.current;
    if (!v || !src) return;
    setReady(false);
    const go = () => {
      v.currentTime = start;
      setReady(true);
    };
    let hls: Hls | null = null;
    if (Hls.isSupported()) {
      hls = new Hls({ startPosition: start, maxBufferLength: 30 });
      hls.loadSource(src);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, go);
    } else {
      v.src = src;
      v.addEventListener("loadedmetadata", go, { once: true });
    }
    return () => {
      hls?.destroy();
      v.removeAttribute("src");
      v.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, start]);
  return ready;
}

export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const { can, toast } = useSession();
  const qc = useQueryClient();
  const refs = { a: params.get("a"), b: params.get("b") };
  const src = { a: useSource(refs.a), b: useSource(refs.b) };
  const vid = { a: useRef<HTMLVideoElement>(null), b: useRef<HTMLVideoElement>(null) };
  const ready = {
    a: useHls(vid.a, src.a.data?.url, src.a.data?.start ?? 0),
    b: useHls(vid.b, src.b.data?.url, src.b.data?.start ?? 0),
  };
  const narrow = typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches;
  const [layout, setLayout] = useState<Layout>(narrow ? "stack" : "side");
  const [speed, setSpeed] = useState<number>(0.25);
  const [linked, setLinked] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [opacity, setOpacity] = useState(0.5);
  const [mirror, setMirror] = useState<Record<Slot, boolean>>({ a: false, b: false });
  const [t, setT] = useState<Record<Slot, number>>({ a: 0, b: 0 });
  // Marks: seconds from each video's start. Start from a saved key moment when there is one.
  const [marks, setMarks] = useState<Record<Slot, number | null>>({ a: null, b: null });
  const [picking, setPicking] = useState<Slot | null>(null);
  useEffect(() => setMarks((m) => ({ ...m, a: src.a.data?.mark ?? null })), [src.a.data?.ref, src.a.data?.mark]);
  useEffect(() => setMarks((m) => ({ ...m, b: src.b.data?.mark ?? null })), [src.b.data?.ref, src.b.data?.mark]);

  const both = (["a", "b"] as const).filter((k) => src[k].data && vid[k].current);
  const mark = (k: Slot) => marks[k] ?? 0;
  const local = (k: Slot) => (vid[k].current?.currentTime ?? 0) - (src[k].data?.start ?? 0);
  const clamp = (k: Slot, sec: number) => Math.min(Math.max(sec, 0), (src[k].data?.end ?? 0) - (src[k].data?.start ?? 0) - 0.01);
  const seekLocal = (k: Slot, sec: number) => {
    const v = vid[k].current;
    if (v && src[k].data) v.currentTime = src[k].data!.start + clamp(k, sec);
  };
  /** Move the other side so both sit the same distance from their marks. */
  const follow = useCallback(
    (from: Slot) => {
      if (!linked) return;
      const to: Slot = from === "a" ? "b" : "a";
      if (!src[to].data) return;
      seekLocal(to, local(from) - mark(from) + mark(to));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [linked, marks, src.a.data, src.b.data],
  );

  useEffect(() => {
    for (const k of ["a", "b"] as const) if (vid[k].current) vid[k].current!.playbackRate = speed;
  }, [speed, ready.a, ready.b]);

  // While playing linked, keep the second video in step with the first.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const a = vid.a.current;
      const b = vid.b.current;
      if (linked && a && b && src.a.data && src.b.data && !a.paused && !b.paused) {
        const want = local("a") - mark("a") + mark("b");
        const frame = 1 / Math.min(src.a.data.fps, src.b.data.fps);
        if (Math.abs(local("b") - want) > 2 * frame) seekLocal("b", want);
      }
      for (const k of ["a", "b"] as const) {
        const v = vid[k].current;
        const s = src[k].data;
        if (v && s && !v.paused && v.currentTime >= s.end - 0.02) v.pause();
      }
      if ([vid.a.current, vid.b.current].every((v) => !v || v.paused)) setPlaying(false);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, linked, marks, src.a.data, src.b.data]);

  const pauseAll = () => {
    for (const k of both) vid[k].current!.pause();
    setPlaying(false);
  };
  const playAll = () => {
    if (linked && src.a.data && src.b.data) follow("a");
    for (const k of both) {
      const v = vid[k].current!;
      if (v.currentTime >= src[k].data!.end - 0.05) seekLocal(k, linked ? mark(k) : 0);
      v.playbackRate = speed;
      v.play().catch(() => {});
    }
    setPlaying(true);
  };
  const toMarks = () => {
    pauseAll();
    for (const k of both) seekLocal(k, mark(k));
  };
  const stepAll = (dir: 1 | -1) => {
    pauseAll();
    for (const k of both) seekLocal(k, local(k) + dir / src[k].data!.fps);
  };
  const stepOne = (k: Slot, dir: 1 | -1) => {
    pauseAll();
    seekLocal(k, local(k) + dir / src[k].data!.fps);
    if (linked) follow(k);
  };
  const setMarkHere = async (k: Slot) => {
    const at = Math.round(local(k) * 1000) / 1000;
    setMarks((m) => ({ ...m, [k]: at }));
    const s = src[k].data;
    // An upload remembers its key moment, so next time it lines up straight away.
    if (s?.uploadId && can.coach) {
      await api(`/api/dev-videos/${s.uploadId}`, { method: "PATCH", body: { markMs: Math.round(at * 1000) } }).catch(() => {});
      qc.invalidateQueries({ queryKey: ["compare-source", s.ref] });
      toast("Key moment saved for this video");
    }
  };

  const choose = (k: Slot, ref: string) => {
    const next = new URLSearchParams(params);
    next.set(k, ref);
    setParams(next, { replace: true });
    setPicking(null);
    pauseAll();
  };
  const swap = () => {
    const next = new URLSearchParams(params);
    if (refs.a) next.set("b", refs.a);
    else next.delete("b");
    if (refs.b) next.set("a", refs.b);
    else next.delete("a");
    setParams(next, { replace: true });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, select, textarea, dialog")) return;
    if (e.key === " ") {
      e.preventDefault();
      playing ? pauseAll() : playAll();
    } else if (e.key === ",") stepAll(-1);
    else if (e.key === ".") stepAll(1);
    else if (e.key === "m") toMarks();
    else if (e.key === "l") setLinked((x) => !x);
    else if (["0", "1", "2", "3"].includes(e.key)) setSpeed(SPEEDS[Number(e.key)]!);
  };

  const pane = (k: Slot) => {
    const s = src[k].data;
    return (
      <div className={`cmp-pane${layout === "overlay" && k === "b" ? " over" : ""}`} key={k}>
        <div className="cmp-video">
          <span className="cmp-badge">{k.toUpperCase()}</span>
          {refs[k] ? (
            <video
              ref={vid[k]}
              playsInline
              muted
              style={{ transform: mirror[k] ? "scaleX(-1)" : undefined, opacity: layout === "overlay" && k === "b" ? opacity : undefined }}
              onTimeUpdate={(e) => {
                // Read the time now: React clears currentTarget before a state updater runs.
                const sec = e.currentTarget.currentTime - (s?.start ?? 0);
                setT((x) => ({ ...x, [k]: sec }));
              }}
              onClick={() => (playing ? pauseAll() : playAll())}
            />
          ) : (
            <button type="button" className="cmp-empty" onClick={() => setPicking(k)}>
              <Icon name="plus" size={28} />
              Choose video {k.toUpperCase()}
            </button>
          )}
          {src[k].error && <p className="cmp-error">{(src[k].error as Error).message}</p>}
        </div>
      </div>
    );
  };

  const paneControls = (k: Slot) => {
    const s = src[k].data;
    const dur = s ? s.end - s.start : 0;
    return (
      <div className="cmp-controls" key={k}>
        <div className="cmp-title">
          <span className="cmp-badge static">{k.toUpperCase()}</span>
          <span>
            <b>{s?.title ?? (refs[k] ? "Loading…" : "No video chosen")}</b>
            {s && <small className="muted">{s.sub}</small>}
          </span>
          <button className="btn small" type="button" onClick={() => setPicking(k)}>
            {refs[k] ? "Change" : "Choose"}
          </button>
        </div>
        {s && (
          <>
            <div className="cmp-scrub">
              <input
                type="range"
                min={0}
                max={Math.max(dur, 0.1)}
                step={1 / s.fps}
                value={Math.min(Math.max(t[k], 0), dur)}
                onChange={(e) => {
                  pauseAll();
                  seekLocal(k, Number(e.target.value));
                  follow(k);
                }}
                aria-label={`Scrub video ${k.toUpperCase()}`}
              />
              {marks[k] !== null && dur > 0 && <i className="cmp-mark" style={{ left: `${(marks[k]! / dur) * 100}%` }} title="Marked moment" />}
            </div>
            <div className="cmp-row">
              <button className="btn small" type="button" onClick={() => stepOne(k, -1)} aria-label={`Back one frame on ${k.toUpperCase()}`}>
                <Icon name="stepback" size={16} />
              </button>
              <button className="btn small" type="button" onClick={() => stepOne(k, 1)} aria-label={`Forward one frame on ${k.toUpperCase()}`}>
                <Icon name="stepfwd" size={16} />
              </button>
              <button className="btn small" type="button" onClick={() => setMarkHere(k)} title="Mark the same moment on both videos (load, foot strike, contact) to line them up">
                <Icon name="target" size={16} />
                Mark this moment
              </button>
              <button className="btn small" type="button" aria-pressed={mirror[k]} onClick={() => setMirror((m) => ({ ...m, [k]: !m[k] }))} title="Flip left to right, to compare a lefty with a righty">
                <Icon name="mirror" size={16} />
                Mirror
              </button>
              <span className="time muted">
                {Math.max(t[k], 0).toFixed(2)} s{marks[k] !== null ? `, mark ${marks[k]!.toFixed(2)} s` : ""}
              </span>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <main className="page compare-page" onKeyDown={onKey}>
      <div className="page-head">
        <h1>Compare</h1>
        <div className="actions">
          <div className="seg small" role="radiogroup" aria-label="Layout">
            {(
              [
                ["side", "Side by side"],
                ["stack", "Stacked"],
                ["overlay", "Overlay"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={layout === k} onClick={() => setLayout(k)}>
                {l}
              </button>
            ))}
          </div>
          <button className="btn" type="button" onClick={swap} disabled={!refs.a && !refs.b}>
            Swap A and B
          </button>
        </div>
      </div>

      <div className={`cmp-stage ${layout}`}>
        {pane("a")}
        {pane("b")}
      </div>

      <div className="cmp-transport" role="toolbar" aria-label="Both videos">
        <button className="btn primary" type="button" onClick={() => (playing ? pauseAll() : playAll())} disabled={!both.length}>
          <Icon name={playing ? "pause" : "play"} size={18} />
          {playing ? "Pause" : linked ? "Play both" : "Play"}
        </button>
        <button className="btn" type="button" onClick={() => stepAll(-1)} disabled={!both.length} aria-label="Back one frame on both">
          <Icon name="stepback" size={18} />
        </button>
        <button className="btn" type="button" onClick={() => stepAll(1)} disabled={!both.length} aria-label="Forward one frame on both">
          <Icon name="stepfwd" size={18} />
        </button>
        <button className="btn" type="button" onClick={toMarks} disabled={!both.length}>
          <Icon name="target" size={18} />
          Go to marks
        </button>
        <div className="seg small" role="radiogroup" aria-label="Speed">
          {SPEEDS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={speed === s} onClick={() => setSpeed(s)}>
              {s}×
            </button>
          ))}
        </div>
        <label className="row toggle" style={{ gap: 6 }}>
          <input type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} />
          <Icon name="link" size={16} />
          Keep in step
        </label>
        {layout === "overlay" && (
          <label className="row" style={{ gap: 6, fontSize: 14 }}>
            B see-through
            <input type="range" min={0.15} max={0.85} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
          </label>
        )}
      </div>

      <div className={`cmp-control-grid ${layout === "side" ? "two" : ""}`}>
        {paneControls("a")}
        {paneControls("b")}
      </div>

      <p className="muted cmp-help">
        To line two swings up, step each video to the same moment (front foot down, or contact) and press <b>Mark this moment</b> on both. With <b>Keep in step</b> on,
        playing, stepping and scrubbing move both videos together from there. Keys: space plays, comma and period step a frame, M goes to the marks, 0 to 3 set the speed.
      </p>

      <PickVideo slot={picking} onClose={() => setPicking(null)} onPick={choose} defaultPlayer={params.get("player")} />
    </main>
  );
}

/** Choose a video for one side: any player's uploads or game at-bats. */
function PickVideo({ slot, onClose, onPick, defaultPlayer }: { slot: Slot | null; onClose: () => void; onPick: (k: Slot, ref: string) => void; defaultPlayer: string | null }) {
  const [playerId, setPlayerId] = useState<string | null>(defaultPlayer);
  const [term, setTerm] = useState("");
  const [tab, setTab] = useState<"uploads" | "atbats" | "pitching">("uploads");
  useEffect(() => {
    if (slot) setPlayerId((p) => p ?? defaultPlayer);
  }, [slot, defaultPlayer]);
  const search = useQuery({
    queryKey: ["find-players", term.trim()],
    queryFn: () => api<{ players: PlayerT[] }>(`/api/players?search=${encodeURIComponent(term.trim())}`),
    enabled: Boolean(slot) && term.trim().length >= 2,
  });
  const player = useQuery({
    queryKey: ["player-name", playerId],
    queryFn: () => api<{ player: PlayerT }>(`/api/players/${playerId}/profile`),
    enabled: Boolean(slot && playerId),
  });
  const uploads = usePlayerUploads(playerId ?? "", Boolean(slot && playerId));
  const clips = useQuery({
    queryKey: ["compare-clips", playerId, tab],
    queryFn: () => api<{ clips: Clip[] }>(`/api/clips${qs({ [tab === "atbats" ? "batterId" : "pitcherId"]: playerId!, kind: "plate_appearance", limit: 60 })}`),
    enabled: Boolean(slot && playerId) && tab !== "uploads",
  });
  const ready = useMemo(() => (uploads.data?.videos ?? []).filter((v) => v.playback), [uploads.data]);
  return (
    <Dialog open={Boolean(slot)} title={`Choose video ${slot?.toUpperCase() ?? ""}`} onClose={onClose}>
      <div className="stack">
        {playerId && player.data ? (
          <div className="row" style={{ justifyContent: "space-between" }}>
            <b>
              {player.data.player.firstName} {player.data.player.lastName}
            </b>
            <button className="btn small" type="button" onClick={() => setPlayerId(null)}>
              Another player
            </button>
          </div>
        ) : (
          <label className="field">
            <span>Player</span>
            <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Type a name" />
          </label>
        )}
        {!playerId && term.trim().length >= 2 && (
          <ul className="pick-list">
            {(search.data?.players ?? []).slice(0, 8).map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setPlayerId(p.id)}>
                  <b>
                    {p.firstName} {p.lastName}
                  </b>
                  <small className="muted">{[p.primaryPosition, p.gradYear && `Class of ${p.gradYear}`].filter(Boolean).join(", ")}</small>
                </button>
              </li>
            ))}
            {search.data && !search.data.players.length && <li className="muted">No players match.</li>}
          </ul>
        )}
        {playerId && (
          <>
            <div className="chip-row" role="group" aria-label="Which videos">
              <button type="button" className="chip" aria-pressed={tab === "uploads"} onClick={() => setTab("uploads")}>
                Uploaded
              </button>
              <button type="button" className="chip" aria-pressed={tab === "atbats"} onClick={() => setTab("atbats")}>
                Game at-bats
              </button>
              <button type="button" className="chip" aria-pressed={tab === "pitching"} onClick={() => setTab("pitching")}>
                Pitching in games
              </button>
            </div>
            {tab === "uploads" ? (
              ready.length ? (
                <ul className="pick-list thumbs">
                  {ready.map((v) => (
                    <li key={v.id}>
                      <button type="button" onClick={() => slot && onPick(slot, `up:${v.id}`)}>
                        <Thumb v={v} />
                        <span>
                          <b>{v.title}</b>
                          <small className="muted">
                            {v.category === "highlight" ? "Highlight" : "Development"}, {KIND_LABEL[v.kind]?.toLowerCase()}, {formatDay(v.recordedOn, { month: "short", year: "numeric" })}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{uploads.isLoading ? "Loading…" : "No uploaded videos for this player."}</p>
              )
            ) : clips.isLoading ? (
              <p className="muted">Loading…</p>
            ) : (clips.data?.clips ?? []).filter((c) => c.sources.length).length ? (
              <ul className="pick-list">
                {(clips.data?.clips ?? [])
                  .filter((c) => c.sources.length)
                  .map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => slot && onPick(slot, `clip:${c.id}`)}>
                        <b>{c.title}</b>
                        <small className="muted">
                          {formatDay(c.gameDate.slice(0, 10), { month: "short", day: "numeric", year: "numeric" })}, {c.matchup}
                        </small>
                      </button>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="muted">No game video for this player yet.</p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
