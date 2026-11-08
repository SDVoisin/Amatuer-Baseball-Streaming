/** Public page a recruiter opens from a share link. No account needed. */
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import type { BattingLine, BattingRates, PitchingLine, PitchingRates } from "@diamond/shared";
import { type Clip, api } from "../api";
import { GlcLogo } from "../components/GlcLogo";
import { ClipPlaylist } from "../components/ClipPlaylist";
import { avg, fixed, formatDate, height, pct } from "../format";

interface ShareData {
  title: string;
  description: string | null;
  expiresAt: string;
  player: {
    name: string;
    gradYear: number | null;
    primaryPosition: string | null;
    positions: string[] | null;
    bats: string | null;
    throws: string | null;
    heightIn: number | null;
    weightLb: number | null;
    school: string | null;
    bio: string | null;
    batting: { line: BattingLine; rates: BattingRates } | null;
    pitching: { line: PitchingLine; ip: string; rates: PitchingRates } | null;
  } | null;
  items: { itemId: string; clip: Clip }[];
  download: string | null;
}

export function SharePage() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["share", token], queryFn: () => api<ShareData>(`/api/share/${token}`), retry: false });
  return (
    <>
      <header className="topbar">
        <span className="brand">
          <GlcLogo className="brand-logo" />
          <span className="brand-words">
            <b>Great Lake</b>
            <b>Canadians</b>
          </span>
        </span>
      </header>
      <main className="page" style={{ maxWidth: 1400 }}>
        {q.isLoading && <p className="muted">Loading…</p>}
        {q.error && (
          <div className="empty">
            <h2>This link isn't working</h2>
            <p>{(q.error as Error).message}. Ask the person who sent it for a new one.</p>
          </div>
        )}
        {q.data && (
          <>
            {q.data.player ? (
              <div className="profile-head" style={{ gridTemplateColumns: "1fr auto" }}>
                <div>
                  <h1>{q.data.player.name}</h1>
                  <div className="facts">
                    {q.data.player.gradYear && (
                      <span>
                        Class of <b>{q.data.player.gradYear}</b>
                      </span>
                    )}
                    {q.data.player.primaryPosition && <b>{q.data.player.positions?.join(", ") || q.data.player.primaryPosition}</b>}
                    <span>
                      Bats/throws <b>{q.data.player.bats ?? "?"}/{q.data.player.throws ?? "?"}</b>
                    </span>
                    {q.data.player.heightIn && <b>{height(q.data.player.heightIn)}</b>}
                    {q.data.player.weightLb && <b>{q.data.player.weightLb} lb</b>}
                    {q.data.player.school && <span>{q.data.player.school}</span>}
                  </div>
                  {q.data.player.bio && <p style={{ maxWidth: "70ch" }}>{q.data.player.bio}</p>}
                </div>
                {q.data.download && (
                  <a className="btn primary" href={q.data.download}>
                    Download video
                  </a>
                )}
              </div>
            ) : (
              <h1 style={{ marginBottom: 20 }}>{q.data.title}</h1>
            )}
            {q.data.player?.batting && (
              <div className="statline" style={{ marginBottom: 16 }}>
                {[
                  ["AVG", avg(q.data.player.batting.rates.AVG)],
                  ["OBP", avg(q.data.player.batting.rates.OBP)],
                  ["SLG", avg(q.data.player.batting.rates.SLG)],
                  ["PA", q.data.player.batting.line.PA],
                  ["HR", q.data.player.batting.line.HR],
                  ["BB", q.data.player.batting.line.BB],
                  ["K%", pct(q.data.player.batting.rates["K%"], 0)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <b>{v}</b>
                    <span>{k}</span>
                  </div>
                ))}
              </div>
            )}
            {q.data.player?.pitching && (
              <div className="statline" style={{ marginBottom: 16 }}>
                {[
                  ["IP", q.data.player.pitching.ip],
                  ["ERA", fixed(q.data.player.pitching.rates.ERA)],
                  ["WHIP", fixed(q.data.player.pitching.rates.WHIP)],
                  ["K", q.data.player.pitching.line.SO],
                  ["BB", q.data.player.pitching.line.BB],
                  ["Strike %", pct(q.data.player.pitching.rates["Strike%"], 0)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <b>{v}</b>
                    <span>{k}</span>
                  </div>
                ))}
              </div>
            )}
            <ClipPlaylist clips={q.data.items.map((i) => i.clip)} emptyText="No clips in this reel." />
            <p className="muted" style={{ marginTop: 24, fontSize: 13 }}>
              Shared privately. This link stops working on {formatDate(q.data.expiresAt, { month: "long", day: "numeric", year: "numeric" })}.
            </p>
          </>
        )}
      </main>
    </>
  );
}
