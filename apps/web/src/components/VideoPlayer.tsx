/**
 * HLS player for full games and clips.
 *
 * Clip mode: give `startSec`/`endSec` (seconds into the playlist). The player seeks to the start,
 * stops at the end and calls `onEnded`, so playlists can auto-advance.
 * Keyboard: space play/pause · , and . step one frame · r restart · 0/1/2/3 speed (0.1×, 0.25×, 0.5×, 1×).
 */
import Hls from "hls.js";
import { type ReactNode, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";

export interface PlayerHandle {
  currentTime: () => number;
  seek: (sec: number) => void;
  play: () => void;
  pause: () => void;
}

const SPEEDS = [0.1, 0.25, 0.5, 1] as const;

const fmt = (s: number) => {
  if (!Number.isFinite(s)) return "0:00";
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const sec = (s % 60).toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m % 60).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

export const VideoPlayer = forwardRef<
  PlayerHandle,
  {
    src: string | null;
    startSec?: number;
    endSec?: number;
    autoPlay?: boolean;
    onEnded?: () => void;
    onTime?: (sec: number) => void;
    caption?: ReactNode;
    controls?: ReactNode;
    emptyText?: string;
    /** Frames per second, so frame steps move exactly one frame (high-speed phone video steps finer). */
    fps?: number | null;
  }
>(function VideoPlayer({ src, startSec, endSec, autoPlay, onEnded, onTime, caption, controls, emptyText, fps }, ref) {
  const FRAME = 1 / (fps && fps > 1 ? fps : 30);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [t, setT] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const endedRef = useRef(false);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  useImperativeHandle(ref, () => ({
    currentTime: () => videoRef.current?.currentTime ?? 0,
    seek: (sec) => {
      if (videoRef.current) videoRef.current.currentTime = sec;
    },
    play: () => void videoRef.current?.play().catch(() => {}),
    pause: () => videoRef.current?.pause(),
  }));

  // The same video with a freshly signed link shouldn't reload the player (and lose its place).
  const srcKey = src?.replace(/^\/media\/[^/]+\//, "/media/") ?? null;
  const srcRef = useRef(src);
  srcRef.current = src;

  useEffect(() => {
    const video = videoRef.current;
    const src = srcRef.current;
    if (!video || !src) return;
    setError(null);
    endedRef.current = false;
    const start = () => {
      if (startSec !== undefined) video.currentTime = startSec;
      video.playbackRate = speed;
      if (autoPlay) video.play().catch(() => {});
    };
    let hls: Hls | null = null;
    if (Hls.isSupported()) {
      hls = new Hls({ startPosition: startSec ?? -1, maxBufferLength: 20 });
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, start);
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) setError(data.type === Hls.ErrorTypes.NETWORK_ERROR ? "Video couldn't load. The link may have expired; reload the page." : "This video can't be played.");
      });
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      video.addEventListener("loadedmetadata", start, { once: true });
    } else {
      setError("This browser can't play the video.");
    }
    return () => {
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
    // speed is applied separately; re-running on speed change would reload the video
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey, startSec, autoPlay]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed]);

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    setT(v.currentTime);
    onTimeRef.current?.(v.currentTime);
    if (endSec !== undefined && v.currentTime >= endSec && !endedRef.current) {
      endedRef.current = true;
      v.pause();
      onEndedRef.current?.();
    }
  };

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (endSec !== undefined && v.currentTime >= endSec - 0.05) v.currentTime = startSec ?? 0;
      endedRef.current = false;
      v.play().catch(() => {});
    } else v.pause();
  }, [endSec, startSec]);

  const step = (dir: 1 | -1) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(startSec ?? 0, v.currentTime + dir * FRAME);
  };
  const restart = () => {
    const v = videoRef.current;
    if (!v) return;
    endedRef.current = false;
    v.currentTime = startSec ?? 0;
    v.play().catch(() => {});
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, select, textarea")) return;
    if (e.key === " ") {
      e.preventDefault();
      toggle();
    } else if (e.key === ",") step(-1);
    else if (e.key === ".") step(1);
    else if (e.key === "r") restart();
    else if (e.key === "0") setSpeed(0.1);
    else if (e.key === "1") setSpeed(0.25);
    else if (e.key === "2") setSpeed(0.5);
    else if (e.key === "3") setSpeed(1);
  };

  const lo = startSec ?? 0;
  const hi = endSec ?? duration;

  if (!src) {
    return (
      <div className="player">
        <div className="placeholder">{emptyText ?? "No video for this yet."}</div>
      </div>
    );
  }

  return (
    <div className="player" tabIndex={0} onKeyDown={onKey} aria-label="Video player">
      {caption && <div className="caption">{caption}</div>}
      <video
        ref={videoRef}
        playsInline
        muted={false}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={onTimeUpdate}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onClick={toggle}
      />
      {error && <div className="caption error-text" style={{ color: "#ffb4ab" }}>{error}</div>}
      <input
        className="scrub"
        type="range"
        min={lo}
        max={Math.max(hi, lo + 0.1)}
        step={0.05}
        value={Math.min(Math.max(t, lo), hi || lo)}
        onChange={(e) => {
          if (videoRef.current) videoRef.current.currentTime = Number(e.target.value);
        }}
        aria-label="Seek"
      />
      <div className="bar">
        <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" onClick={() => step(-1)} aria-label="Back one frame">
          ‹ Frame
        </button>
        <button type="button" onClick={() => step(1)} aria-label="Forward one frame">
          Frame ›
        </button>
        <button type="button" onClick={restart}>
          Replay
        </button>
        {SPEEDS.map((s) => (
          <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} title={s < 1 ? "Slow motion" : "Normal speed"}>
            {s === 1 ? "1×" : `${s}×`}
          </button>
        ))}
        {controls}
        <span className="time">
          {fmt(t - lo)} / {fmt(hi - lo)}
        </span>
      </div>
    </div>
  );
});
