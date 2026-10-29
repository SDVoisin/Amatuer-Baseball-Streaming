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

## What's in Phase 2: live games

- **Field server.** A small program on the press-box PC at each field (`apps/field-agent`).
  - Records every camera to local disk with one encode per camera.
  - Mixes the program feed: the camera the operator picked, the score bug and the audio level.
  - Pushes the program feed to Diamond as it records, so the game can be watched, tagged and clipped live.
  - Streams to YouTube, Facebook, Twitch or any RTMP/SRT address. Each destination has its own relay, so one that drops reconnects on its own and never touches the recording.
  - After the game, uploads every camera's full recording, resumably, already lined up on the game clock.
  - Starts and stops games on schedule, and keeps recording if the internet drops.
- **Control room** (a game's **Control room** tab).
  - Live preview of every camera, with audio meters.
  - Preview, then **Take**. Switching is seamless when FFmpeg has ZeroMQ, and a short gap otherwise.
  - Go live and stop, score bug on/off, stream audio level.
  - Shows the status of each stream destination and of the after-game uploads.
  - One operator at a time holds control. Anyone else can take over, and the hold lapses after a minute without the page open.
  - The program feed has replay, frame stepping and slow motion.
- **Instant replay at the field.** The field server serves a replay page on the field Wi-Fi (`http://<press-box-PC>:8090`). It has every camera, scrubbing, frame steps, slow motion, in/out points, loop and zoom, and exports clips. It works with no internet.
- **Score bug fed by the pitch log.**
  - Count, outs, runners, score, the batter's line today and the pitcher's pitch count and last pitch.
  - Burned into the stream by the field server.
  - Also available as a transparent page for OBS or vMix (`/overlay/<game>?k=<key>`; the link is on the Control room tab).
- **Live tagging.** The tagging console has three clocks:
  - **Field clock**: tap as the pitch is thrown; time comes from the field server, synced to the platform.
  - **Video position**: tag from the stream from anywhere.
  - **Manual clock**: for games with no field server.
  Clips work during the game, while the program feed is still recording.
- **Fields registry** (**Fields** in the menu).
  - Each field's server: online status, upload speed, disk and switching mode.
  - A one-time setup token and run command for each field server.
  - Cameras with live snapshots, plus an upload-speed test.
  - Recording settings per game estimate the upload speed needed and compare it with the last test.
- **Guardian consent.** A parent or guardian (or an admin) records filming consent on the player's profile. Outside sharing needs both consent and approval of outside sharing.

See the [system design document](https://claude.ai/artifact/JM4R6DvNvuFogjJFb7rq1d) for the full plan.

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
| `operator@example.com` | A game → **Control room**, **Tag pitches**, **Lineups**, **Video files**; **Fields** |
| `coach@example.com` | **Video search**, box scores, playlists, sharing a reel |
| `parent@example.com` | Their child's profile and the outside-sharing switch |
| `player@example.com` | Own profile, team games, own reels |
| `admin@example.com` | Everything |

The demo video is a test pattern with the **game clock burned in**, so you can see that each clip
starts and stops where it should.

## Running a field server

On the press-box PC (Windows, macOS or Linux) install Node 20+, pnpm and FFmpeg. For seamless
camera switching, use an FFmpeg build with ZeroMQ (`--enable-libzmq`, as in most full builds).

1. In Diamond, as an admin, open **Fields**, pick the field, and choose **Set up field server**. Copy the token; it's shown once.
2. On the PC, check out this repo, run `pnpm install`, then:

   ```bash
   DIAMOND_URL=https://diamond.yourleague.org FIELD_TOKEN=fs_... pnpm --filter @diamond/field-agent start
   ```

3. Add the cameras under **Fields**. One camera is enough (a camcorder behind center field into a capture card works); add more angles when you have them. Snapshots appear within a few seconds of the PC connecting.
4. On a game's **Control room** tab, choose the cameras, stream destinations, bitrates and where the score bug sits (top suits a center-field camera, where the action fills the bottom of the frame). With **Start automatically before the game** on, the field server starts recording before first pitch.

| Setting | Default | |
| --- | --- | --- |
| `DIAMOND_URL` | `http://localhost:4000` | Your Diamond address |
| `FIELD_TOKEN` | (required) | From **Set up field server** |
| `DATA_DIR` | `./field-data` | Where recordings are kept. Plan about 4 GB per camera per game at 8 Mbps |
| `REPLAY_PORT` | `8090` | Instant-replay page on the field network |
| `FFMPEG_PATH`, `FFPROBE_PATH` | `ffmpeg`, `ffprobe` | If they aren't on the PATH |
| `FONT_FILE` | a system font | Font for the burned-in score bug |

Camera addresses:

| Address | Source |
| --- | --- |
| `rtsp://user:pass@192.168.1.20:554/stream1` | IP camera (most PTZ and security cameras) |
| `srt://192.168.1.30:9000`, `udp://…`, `rtmp://…` | Encoders and phones with a streaming app |
| `v4l2:/dev/video0` or `v4l2:/dev/video0\|alsa:hw:1` | HDMI capture card on Linux, with optional audio |
| `decklink:DeckLink Mini Recorder` | Blackmagic card |
| `avfoundation:0:0` / `dshow:video=Cam Link 4K` | Capture device on macOS / Windows |
| `file:/path/to/clip.mp4` | A looping file, for rehearsals |
| `test:High home` | A test pattern with a moving clock and tone |

**Upload speed.** Needed upload = program bitrate × number of stream destinations (Diamond
counts as one), plus 3 Mbps for snapshots and overhead, plus 20% headroom. A 4.5 Mbps program
sent to Diamond and YouTube needs about 14.4 Mbps. Camera recordings upload after the game, so
they don't count. Use **Test upload speed** on the Fields page before game day.

## How it fits together

```
packages/shared    Baseball engine: game-state replay, clip rules, stats, API schemas, live score bug (pure TS, unit-tested)
apps/api           Fastify + PostgreSQL (Drizzle). Routes, video pipeline (FFmpeg), job queue, field-server API, seed
apps/web           React + Vite. Control room, tagging console, video search, profiles, playlists, overlay, share page
apps/field-agent   Field server: camera capture, program mixer, stream relays, live push, uploads, instant replay
```

- **The game log is the source of truth.** `log_entries` holds every pitch, plate-appearance
  result and event. After every change, `rebuildGame()` replays it with the shared engine and
  rewrites the derived tables (`plate_appearances`, `pitches`, `clips`, `clip_players`, per-game
  stat lines) in one transaction. Clip IDs stay stable across rebuilds, so playlists keep working.
- **Video is virtual until it needs to be real.** A clip is a game-clock window. Playback maps it onto each camera's HLS rendition. Only downloads and reels are rendered to MP4, in the background worker.
- **Jobs** (transcoding, rendering) run on a Postgres-backed queue. No extra infrastructure is needed, and several workers can run side by side.
- **One clock for the whole game.**
  - Each camera's start is measured in platform time (the field server syncs its clock with `/api/time`).
  - The program mixer puts every camera on that shared timeline.
  - Game clock 0 is the capture time of the program feed's first frame.
  - Live clips, tags made at the field and the after-game camera uploads therefore all line up, without anyone syncing angles by hand.
- **Field server ↔ platform.** The field server authenticates with a device token that only
  reaches the field-server routes. It long-polls a heartbeat. Health goes up with each poll, and
  control-room commands (go live, take, score bug, audio, stop) come back down within a fraction
  of a second. Stream keys are stored encrypted and only ever shown masked.

Storage is local disk (`STORAGE_DIR`), laid out so it maps 1:1 onto an object-storage bucket. When
the league moves to the cloud, swap in R2/S3 for storage and Cloudflare Stream or Mux for playback.

## Tests

```bash
pnpm test        # engine + field-server unit tests, API integration tests (needs Postgres; see TEST_DATABASE_URL)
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

## Not built yet (Phase 3)

- Dugout iPad live video
- Radar/tracking-data imports (TrackMan, Rapsodo, Yakkertech CSV)
- Computer-vision pitch detection and automated camera framing
- A native tablet app (the tagging console runs in the tablet's browser today)
- Password reset by email
