/**
 * Score bug as a transparent web page, for OBS / vMix browser sources (1920×1080).
 * Updates every second from the pitch log. Opened with the game's overlay key, no sign-in.
 */
import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import type { LiveGameState } from "@diamond/shared";

const css = `
html, body, #root { background: transparent !important; margin: 0; }
.bug { position: fixed; left: 3.2vw; bottom: 5vh; font-family: var(--font); color: #f3f5f2; display: flex; flex-direction: column; align-items: flex-start; gap: 0.35vw;
  transition: opacity 300ms ease, transform 300ms ease; }
.bug.top { bottom: auto; top: 4vh; }
.bug.hidden { opacity: 0; transform: translateY(1vw); }
.bug .main { display: flex; align-items: stretch; background: #173a2c; border-radius: 0.35vw; overflow: hidden; box-shadow: 0 0.4vw 1.2vw rgba(0,0,0,.35); }
.bug .teams { display: grid; grid-template-columns: 0.35vw auto auto; font-stretch: 72%; font-weight: 800; font-size: 1.75vw; line-height: 1.25; }
.bug .teams .stripe { width: 0.35vw; }
.bug .teams .name { padding: 0.15vw 0.9vw 0.15vw 0.7vw; letter-spacing: 0.02em; }
.bug .teams .runs { padding: 0.15vw 0.9vw; text-align: right; background: rgba(0,0,0,.18); font-variant-numeric: tabular-nums; min-width: 2.2vw; }
.bug .teams .bat { color: #f2b33d; }
.bug .sit { display: flex; align-items: center; gap: 1.1vw; padding: 0 1.2vw; border-left: 0.12vw solid rgba(255,255,255,.12); }
.bug .inn { font-stretch: 72%; font-weight: 800; font-size: 2.1vw; display: flex; align-items: center; gap: 0.3vw; }
.bug .inn small { font-size: 0.9vw; color: #a9c2b5; }
.bug .count { font-stretch: 72%; font-weight: 800; font-size: 2.1vw; font-variant-numeric: tabular-nums; }
.bug .outs { display: flex; gap: 0.35vw; }
.bug .outs i { width: 0.75vw; height: 0.75vw; border-radius: 50%; background: #2b5544; }
.bug .outs i.on { background: #e2483d; box-shadow: 0 0 0.5vw rgba(226,72,61,.8); }
.bug .bases rect { fill: #2b5544; stroke: #a9c2b5; stroke-width: 1.5; }
.bug .bases rect.on { fill: #f2b33d; stroke: #f2b33d; }
.bug .line { align-self: flex-start; background: rgba(14,34,25,.92); border-radius: 0.3vw; padding: 0.3vw 0.9vw; font-size: 1.15vw; font-weight: 600; display: flex; gap: 0.9vw; }
.bug .line b { font-weight: 800; font-stretch: 72%; font-size: 1.35vw; }
.bug .line span { color: #a9c2b5; }
`;

export function OverlayPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const key = params.get("k") ?? "";
  const [s, setS] = useState<LiveGameState | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/games/${id}/live-state?k=${encodeURIComponent(key)}`, { credentials: "include" });
        if (!res.ok) throw new Error((await res.json()).error ?? "Can't load the game");
        if (!stop) {
          setS(await res.json());
          setErr(null);
        }
      } catch (e) {
        if (!stop) setErr((e as Error).message);
      }
      if (!stop) setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [id, key]);

  if (err && !s) return <p style={{ color: "#fff", background: "#b4261c", padding: 12, fontFamily: "sans-serif" }}>Score bug: {err}</p>;
  if (!s) return null;
  const batting = s.half === "top" ? "away" : "home";
  return (
    <>
      <style>{css}</style>
      <div className={`bug${s.overlayPosition === "top" ? " top" : ""}${s.overlayVisible ? "" : " hidden"}`} aria-hidden={!s.overlayVisible}>
        <div className="main">
          <div className="teams">
            <span className="stripe" style={{ background: s.away.color ?? "#a9c2b5" }} />
            <span className={`name${batting === "away" ? " bat" : ""}`}>{s.away.shortName}</span>
            <span className="runs">{s.away.score}</span>
            <span className="stripe" style={{ background: s.home.color ?? "#a9c2b5" }} />
            <span className={`name${batting === "home" ? " bat" : ""}`}>{s.home.shortName}</span>
            <span className="runs">{s.home.score}</span>
          </div>
          <div className="sit">
            <div className="inn">
              <small>{s.half === "top" ? "▲" : "▼"}</small>
              {s.inning}
            </div>
            <svg className="bases" width="4.2vw" height="3.1vw" viewBox="0 0 64 48" aria-hidden="true">
              <rect className={s.bases[2] ? "on" : ""} x="25" y="3" width="14" height="14" transform="rotate(45 32 10)" />
              <rect className={s.bases[3] ? "on" : ""} x="7" y="21" width="14" height="14" transform="rotate(45 14 28)" />
              <rect className={s.bases[1] ? "on" : ""} x="43" y="21" width="14" height="14" transform="rotate(45 50 28)" />
            </svg>
            <div>
              <div className="count">
                {s.balls}-{s.strikes}
              </div>
              <div className="outs" aria-label={`${s.outs} outs`}>
                <i className={s.outs >= 1 ? "on" : ""} />
                <i className={s.outs >= 2 ? "on" : ""} />
              </div>
            </div>
          </div>
        </div>
        {s.batter && (
          <div className="line">
            <b>
              {s.batter.number ? `#${s.batter.number} ` : ""}
              {s.batter.name.toUpperCase()}
            </b>
            <span>{s.batter.today}</span>
            {s.batter.season && <span>{s.batter.season}</span>}
          </div>
        )}
        {s.pitcher && (
          <div className="line">
            <span>P</span>
            <b>{s.pitcher.name.toUpperCase()}</b>
            <span>{s.pitcher.pitches} PITCHES</span>
            {s.lastPitch?.velocityMph && (
              <span>
                LAST {Math.round(s.lastPitch.velocityMph)} MPH{s.lastPitch.pitchType ? ` ${s.lastPitch.pitchType.toUpperCase()}` : ""}
              </span>
            )}
          </div>
        )}
      </div>
    </>
  );
}
