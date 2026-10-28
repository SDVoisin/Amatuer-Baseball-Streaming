/**
 * The scoreboard: score, inning, ball/strike/out bulbs, runners, and the current matchup.
 */
import type { ReactNode } from "react";

function Bulbs({ n, of, kind, label }: { n: number; of: number; kind: "b" | "s" | "o"; label: string }) {
  return (
    <>
      <span>{label}</span>
      <span className="bulbs" role="img" aria-label={`${n} ${label === "B" ? "balls" : label === "S" ? "strikes" : "outs"}`}>
        {Array.from({ length: of }, (_, i) => (
          <span key={i} className={`bulb ${kind}${i < n ? " on" : ""}`} />
        ))}
      </span>
    </>
  );
}

export function Bases({ on, size = 64 }: { on: { 1: boolean; 2: boolean; 3: boolean }; size?: number }) {
  const label = [on[1] && "first", on[2] && "second", on[3] && "third"].filter(Boolean);
  return (
    <svg
      className="diamond-svg"
      width={size}
      height={size * 0.75}
      viewBox="0 0 64 48"
      role="img"
      aria-label={label.length ? `Runners on ${label.join(", ")}` : "Bases empty"}
    >
      <rect className={`base${on[2] ? " on" : ""}`} x="25" y="3" width="14" height="14" transform="rotate(45 32 10)" />
      <rect className={`base${on[3] ? " on" : ""}`} x="7" y="21" width="14" height="14" transform="rotate(45 14 28)" />
      <rect className={`base${on[1] ? " on" : ""}`} x="43" y="21" width="14" height="14" transform="rotate(45 50 28)" />
    </svg>
  );
}

export function Scoreboard(props: {
  away: string;
  home: string;
  score: { away: number; home: number };
  inning: number;
  half: "top" | "bottom";
  balls: number;
  strikes: number;
  outs: number;
  bases: { 1: boolean; 2: boolean; 3: boolean };
  matchup?: ReactNode;
}) {
  const battingAway = props.half === "top";
  return (
    <div className="board" aria-label="Scoreboard">
      <div className="teams">
        <span className={battingAway ? "batting" : undefined}>{props.away}</span>
        <span className="runs">{props.score.away}</span>
        <span className={!battingAway ? "batting" : undefined}>{props.home}</span>
        <span className="runs">{props.score.home}</span>
      </div>
      <div className="inning" aria-label={`${props.half === "top" ? "Top" : "Bottom"} of inning ${props.inning}`}>
        <span className="arrow">{props.half === "top" ? "▲" : "▼"}</span>
        {props.inning}
      </div>
      <div className="situation">
        <div className="lights">
          <Bulbs n={props.balls} of={3} kind="b" label="B" />
          <Bulbs n={props.strikes} of={2} kind="s" label="S" />
          <Bulbs n={props.outs} of={2} kind="o" label="O" />
        </div>
        <Bases on={props.bases} />
      </div>
      {props.matchup && <div className="matchup">{props.matchup}</div>}
    </div>
  );
}
