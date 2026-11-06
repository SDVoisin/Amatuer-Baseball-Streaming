/**
 * Plays a list of clips back to back, Synergy-style: auto-advance, camera-angle switch,
 * previous/next, and a list to jump around. Keyboard: ← → previous/next clip.
 */
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { Clip } from "../api";
import { ANGLE_NAMES, OUTCOME_SHORT, formatDate, label } from "../format";
import { AtBatExport } from "./AtBatExport";
import { VideoPlayer } from "./VideoPlayer";

export function clipMeta(c: Clip) {
  const parts: string[] = [];
  if (c.inning) parts.push(`${c.half === "top" ? "Top" : "Bot"} ${c.inning}`);
  if (c.pitch) {
    parts.push(`${c.pitch.balls}-${c.pitch.strikes}`);
    if (c.pitch.pitchType) parts.push(label(c.pitch.pitchType));
    if (c.pitch.velocityMph) parts.push(`${Math.round(c.pitch.velocityMph)} mph`);
  }
  return parts.join(", ");
}

export function ClipRow({ clip, current, onClick, right }: { clip: Clip; current?: boolean; onClick: () => void; right?: ReactNode }) {
  return (
    <li className={current ? "current" : undefined}>
      <button type="button" onClick={onClick} aria-current={current ? "true" : undefined}>
        <span className="t">
          {clip.batterName ?? clip.title}
          {clip.pitcherName && <span className="muted" style={{ fontWeight: 400 }}> vs {clip.pitcherName}</span>}
        </span>
        <span className="r">{right ?? (clip.outcome ? OUTCOME_SHORT[clip.outcome] ?? label(clip.outcome) : clip.pitch ? label(clip.pitch.result) : "")}</span>
        <span className="m">
          {formatDate(clip.gameDate)} {clip.matchup}
          {clipMeta(clip) && ` · ${clipMeta(clip)}`}
          {clip.sources.length === 0 && <span className="novideo"> · no video yet</span>}
        </span>
      </button>
    </li>
  );
}

export function ClipPlaylist({
  clips,
  emptyText = "No clips match.",
  listHeader,
  sidebar = true,
  itemRight,
}: {
  clips: Clip[];
  emptyText?: string;
  listHeader?: ReactNode;
  sidebar?: boolean;
  itemRight?: (c: Clip, i: number) => ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [angle, setAngle] = useState("cf");
  const [auto, setAuto] = useState(true);
  const [autoPlay, setAutoPlay] = useState(false);
  const ids = clips.map((c) => c.id).join(",");
  useEffect(() => {
    setIndex(0);
    setAutoPlay(false);
  }, [ids]);

  const clip = clips[index];
  const source = useMemo(() => clip?.sources.find((s) => s.angle === angle) ?? clip?.sources[0], [clip, angle]);
  const angles = clip?.sources.map((s) => s.angle) ?? [];

  const go = (i: number) => {
    if (i < 0 || i >= clips.length) return;
    setIndex(i);
    setAutoPlay(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea")) return;
      if (e.key === "ArrowRight") go(index + 1);
      if (e.key === "ArrowLeft") go(index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!clips.length) return <div className="empty">{emptyText}</div>;

  const player = (
    <VideoPlayer
      key={`${clip?.id}-${source?.angle}`}
      src={source?.url ?? null}
      startSec={source?.startOffsetSec}
      endSec={source ? source.startOffsetSec + source.durationSec : undefined}
      autoPlay={autoPlay}
      emptyText="This clip's game video hasn't been uploaded or processed yet."
      onEnded={() => {
        if (auto && index < clips.length - 1) go(index + 1);
      }}
      caption={
        clip && (
          <span>
            {index + 1} of {clips.length}: {clip.title}
            <span style={{ fontWeight: 400, color: "var(--on-board-2)" }}>
              {" "}
              · {clip.batterName ?? ""}
              {clip.pitcherName ? ` vs ${clip.pitcherName}` : ""} · {formatDate(clip.gameDate)} {clip.matchup}
            </span>
          </span>
        )
      }
      controls={
        <>
          <button type="button" onClick={() => go(index - 1)} disabled={index === 0}>
            ‹ Prev
          </button>
          <button type="button" onClick={() => go(index + 1)} disabled={index >= clips.length - 1}>
            Next ›
          </button>
          <button type="button" aria-pressed={auto} onClick={() => setAuto(!auto)}>
            Auto-advance
          </button>
          {clip?.kind === "plate_appearance" && source && (
            <AtBatExport key={clip.id} clipId={clip.id} angle={source.angle} title={`${clip.batterName ?? clip.title}${clip.pitcherName ? ` vs ${clip.pitcherName}` : ""}, ${formatDate(clip.gameDate)}`} />
          )}
          {angles.length > 1 &&
            angles.map((a) => (
              <button key={a} type="button" aria-pressed={source?.angle === a} onClick={() => setAngle(a)}>
                {ANGLE_NAMES[a] ?? a}
              </button>
            ))}
        </>
      }
    />
  );

  if (!sidebar) return player;
  return (
    <div className="split">
      <div>{player}</div>
      <div className="stack">
        {listHeader}
        <ul className="cliplist" aria-label="Clips">
          {clips.map((c, i) => (
            <ClipRow key={c.id} clip={c} current={i === index} onClick={() => go(i)} right={itemRight?.(c, i)} />
          ))}
        </ul>
      </div>
    </div>
  );
}
