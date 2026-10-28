# Diamond — league video and player development

Game video, pitch-by-pitch logging, auto-clipped at-bats and pitcher outings, player profiles
with stats, and recruiting reels for an amateur baseball league. Modeled on how Synergy and
TrueMedia work: **every pitch is a database row, and every row points to a moment in the video.**
Clips and stats are both derived from that one log, so they can never disagree.

## What's in Phase 1

- **Tagging console** (tablet-first web app). The scorer logs each pitch in two or three taps:
  - Each pitch is timed against the game video, or a live clock if the video isn't up yet.
  - Pitch type, speed and location are optional.
  - Balls in play take the outcome, spray direction, fielder and where every runner ended up, pre-filled with standard scoring defaults.
  - Between-pitch events (steals, wild pitches, pickoffs) and substitutions are supported.
  - Undo, edit or remove any entry. Every change is validated by replaying the whole game first, so the log can't get into an impossible state.
- **Automatic clips.** Every pitch, plate appearance, defensive play and baserunning event gets a clip on every camera angle. Clips are pointers into the video, never re-encoded, so a corrected timestamp re-cuts them instantly. Operators can trim any clip, and trims survive re-tagging.
- **Video pipeline.**
  - Uploads are chunked and resumable, for flaky field connections.
  - FFmpeg transcodes to HLS with a keyframe every second, and builds scrub thumbnails.
  - Each clip gets its own small playlist of just the segments it needs.
  - Camera angles are synced by a per-file game-clock offset.
  - Media URLs are signed and expire.
- **Video search.** Filter by batter, pitcher, count, outs, runners, inning, pitch type, result, batted ball, handedness and velocity. Matching clips play back to back with angle switching, frame stepping and slow motion. Filters live in the URL, and any search can be saved as a playlist.
- **Player profiles.** Hitting and pitching stats computed from the log (AVG/OBP/SLG/OPS, K%, BB%, ERA, WHIP, strike %, first-pitch strike %, whiff %). Each profile also has:
  - game logs
  - pitch mix with velocity
  - spray charts and pitch-location charts
  - development measurements over time
  - pitch-count and rest-day tracking against league rules
- **Recruiting reels.**
  - Start from a template (every hit, every at-bat, every strikeout pitched), then reorder and trim.
  - Render to one MP4 with a title card (name, class, position, measurables, stat line).
  - Share by private, expiring link with view tracking.
  - A parent or guardian must allow outside sharing first.
- **Roles and privacy.**
  - Roles: admin, operator, coach, player, parent and recruiter.
  - Players and parents see their own team.
  - Minors' birth dates, hometowns and schools are hidden from anyone who shouldn't see them.
  - Consent is recorded per player.

See the [system design document](https://claude.ai/artifact/JM4R6DvNvuFogjJFb7rq1d) for the full plan, including Phase 2:

- field servers
- a live-stream control room
- overlays fed by the pitch log
- dugout iPads

## Quick start

Requirements: Node 20+, pnpm 10, PostgreSQL 16 (or Docker), FFmpeg.

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres        # or point DATABASE_URL at your own Postgres
pnpm db:migrate
pnpm db:seed --video                 # sample league + a demo game with video (omit --video to skip)
pnpm dev                             # API on :4000 (with video worker), web on :5173
```

Open http://localhost:5173 and sign in with any sample account (password `diamond123`):

| Account | What to try |
| --- | --- |
| `operator@example.com` | A game → **Tag pitches**, **Lineups**, **Video files** |
| `coach@example.com` | **Video search**, box scores, playlists, sharing a reel |
| `parent@example.com` | Their child's profile and the outside-sharing switch |
| `player@example.com` | Own profile, team games, own reels |
| `admin@example.com` | Everything |

The demo video is a test pattern with the **game clock burned in**, so you can see that each clip
starts and stops where it should.

## How it fits together

```
packages/shared   Baseball engine: game-state replay, clip rules, stats, API schemas (pure TS, unit-tested)
apps/api          Fastify + PostgreSQL (Drizzle). Routes, video pipeline (FFmpeg), job queue, seed
apps/web          React + Vite. Tagging console, video search, profiles, playlists, share page
```

- **The game log is the source of truth.** `log_entries` holds every pitch, plate-appearance
  result and event. After every change, `rebuildGame()` replays it with the shared engine and
  rewrites the derived tables (`plate_appearances`, `pitches`, `clips`, `clip_players`, per-game
  stat lines) in one transaction. Clip IDs stay stable across rebuilds, so playlists keep working.
- **Video is virtual until it needs to be real.** A clip is a game-clock window. Playback maps it onto each camera's HLS rendition. Only downloads and reels are rendered to MP4, in the background worker.
- **Jobs** (transcoding, rendering) run on a Postgres-backed queue. No extra infrastructure is needed, and several workers can run side by side.

Storage is local disk (`STORAGE_DIR`), laid out so it maps 1:1 onto an object-storage bucket. When
the league moves to the cloud, swap in R2/S3 for storage and Cloudflare Stream or Mux for playback.

## Tests

```bash
pnpm test        # engine unit tests + API integration tests (needs Postgres; see TEST_DATABASE_URL)
pnpm typecheck
```

CI runs both on every push (`.github/workflows/ci.yml`).

## Deploying

The Docker image runs the API, which also serves the built web app. Run the same image a second
time as the video worker:

```bash
docker compose --profile full up --build     # Postgres + API/web on :4000 + worker
```

In production set a long random `SESSION_SECRET`, `WEB_ORIGIN` to your public URL, and mount
persistent storage at `/data` (or move storage to a bucket).

## Keyboard shortcuts

- **Tagging:** `b` ball · `c` called strike · `s` swinging strike · `f` foul · `x` in play · `h` hit by pitch · `m` mark time · `u` undo
- **Player:** space play/pause · `,` `.` frame step · `r` replay · `1` `2` `3` speed · `←` `→` previous/next clip

## Not built yet

- Live stream ingest (RTMP/SRT) and the web control room
- Overlays and score bug fed by the pitch log
- Field server software
- Dugout live video
- Radar/tracking-data imports (TrackMan, Rapsodo, Yakkertech CSV)
- Computer-vision pitch detection
- A native tablet app (the tagging console runs in the tablet's browser today)
- Password reset by email
