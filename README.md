# Diamond Insights — league video and player development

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
- **Past stats from GameChanger.** Development → Past stats keeps past seasons' team stat tables as a reference. Copy the batting, pitching or fielding table from the GameChanger stats page (or its CSV export) and paste it; names are matched to players (full name, initial, jersey number), unmatched lines can be linked by hand, and linked lines show on each player's profile. Sortable, with GameChanger's abbreviations explained on hover. Staff only.
- **Biomechanics (markerless motion capture).** Development → Biomechanics analyses a pitch or swing from ordinary video, like Uplift-style tools: choose a player and a clip (a new file or one already uploaded), mark the 1–3 seconds of the rep, and the body is tracked frame by frame in the coach's browser (Google MediaPipe Pose Landmarker, heavy model, served from this site; video never leaves it). It finds leg lift, foot plant and release (or load, foot down and contact), draws the skeleton over the video with frame stepping and slow motion, and measures stride, front-leg flexion and block, hip–shoulder separation, pelvis and trunk rotation speeds and the kinematic sequence, trunk tilts, arm slot, timing and head movement. Every number is labelled Reliable, Use for trends or Rough estimate, following published validation of markerless systems against marker-based labs (shoulder external rotation isn't reported from one camera). Coaches can move any key moment to the right frame and the numbers recompute; the app spots a wrong throwing or batting side from the stride foot. Slow-motion files that play at 30 fps are handled by saying what they were filmed at. Analyses are saved with the video, compared side by side, and trended on the player's Biomechanics tab. Staff only. Best results: side-on, tripod, whole body in frame, 120–240 fps.
- **Training programs with RPE.** Development → Program imports the S&C program workbook (every "S&C Block" sheet, the warm-up, the coaches' notes and the exercise library with video links) or builds one from scratch. The editor works block by block: training days, exercises (typed from the library), a prescription per week ("4x3 @80%", "3x8/side", "3x5 @ 2-3 RIR"); a new block can copy an earlier one. Assign players with a start date and each sees their week under Workouts on their phone: every exercise has a green 1–10 RPE scale above it, the weight used (with "@80%" turned into a weight from their max on record), and the whole workout gets a session RPE and minutes. Staff can log or correct for anyone; parents can follow. Volume load (sets × reps × weight) and session load (session RPE × minutes) add up by week, with this week against the last four flagged when it jumps, per player and for the team, plus each lift's progress.
- **Edit a profile.** "Edit profile" on any player page: name, positions (tap every position they play; the first is their main one), bats/throws, height, weight, class, birth date, school, hometown and a short bio. Staff can edit anyone and also set the jersey number and, for alumni, where they are now; a player can edit their own profile and a parent their child's.
- **Alumni.** Add an alumnus in one step on the Alumni page (name, where they are now, position, size), with a player login if you enter their email: you get a welcome link to copy, email or text. Then track them like any player: "Log a test result" and "Log a lift" on their Testing tab, TrackMan sessions, uploaded video with slow motion and compare, and a training program. Former players already in the system can be moved over from past rosters with their history. The Alumni page shows their latest numbers, login status and when they last trained; "Alumni" is a group wherever staff pick players.
- **TrackMan from a screenshot.** On a new TrackMan session, drop, paste (Ctrl/⌘+V) or choose a screenshot of a TrackMan bullpen summary or hitting report and the form fills itself: per pitch type velo, spin, IVB, HB, extension, release height and side, spin axis (2D and 3D), gyro and spin efficiency; for hitting, the session summary plus hard-hit, sweet-spot and ground/line/fly-ball rates worked out from the pitch-by-pitch table. The text is read in the browser, nothing leaves the site; each screenshot is read three ways and every number goes by majority, impossible values are left blank, and filled boxes stay highlighted until checked. The screenshot is attached to the session.
- **Uploaded video and Compare.** Each player profile takes uploaded video: last season's clipped highlights as a reference, and development video (bullpens, cage work, lifts). Upload several clips at once in the background; choose whether the player and family can see them. Compare puts any two videos (uploads or game at-bats, any players) side by side, stacked or overlaid, with mirror, frame steps and slow motion down to 0.1×. Mark the same moment on both and they play, step and scrub together; uploads remember their marked moment. A comparison's address can be sent to another coach.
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
  - Pushes the program feed to Diamond Insights as it records, so the game can be watched, tagged and clipped live.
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

## Running a league

- **First admin.** A new install has no accounts. `pnpm league:setup "League name" you@example.com "Your Name"` creates the league and its first admin and prints a one-time welcome link. Open it to choose a password.
- **League setup** (**League** in the menu). Seasons, teams and rosters. Paste a roster straight from a spreadsheet or a team website, one player per line (number, name, position, bats/throws, class, in any order). Pasting again updates numbers and positions without duplicating anyone. **Fields** holds the ballparks. The **Games** page shows a checklist until the season, teams, rosters and a field are in place.
- **People** (admins). Invite operators, coaches, players, parents and recruiters, link them to their teams and players, disable accounts and issue password-reset links. Diamond Insights doesn't send email yet, so invite and reset links are shown to copy and send yourself. Invite links last 14 days and reset links 3 days, and each works once. Repeated wrong passwords are throttled.
- **Camcorder footage.** On a game's **Video files** tab, upload the recording. Camcorders split long recordings into several files (00034.MTS, 00035.MTS, …): select them all and leave **One continuous recording** ticked. They're placed end to end on the game clock and play, tag and export as one video. Enter where the recording starts on the game clock, then nudge it by 0.1 s or 1 s on the same tab until tagged pitches line up.

See the [system design document](https://claude.ai/artifact/JM4R6DvNvuFogjJFb7rq1d) for the full plan.

## Quick start

Requirements: Node 20+, pnpm 10, PostgreSQL 16 (or Docker), FFmpeg. This is for development; to run Diamond Insights for a league, see [Deploying](#deploying).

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

1. In Diamond Insights, as an admin, open **Fields**, pick the field, and choose **Set up field server**. Copy the token; it's shown once.
2. On the PC, check out this repo, run `pnpm install`, then:

   ```bash
   DIAMOND_URL=https://diamondinsightsnetwork.com FIELD_TOKEN=fs_... pnpm --filter @diamond/field-agent start
   ```

3. Add the cameras under **Fields**. One camera is enough (a camcorder behind center field into a capture card works); add more angles when you have them. Snapshots appear within a few seconds of the PC connecting.
4. On a game's **Control room** tab, choose the cameras, stream destinations, bitrates and where the score bug sits (top suits a center-field camera, where the action fills the bottom of the frame). With **Start automatically before the game** on, the field server starts recording before first pitch.

| Setting | Default | |
| --- | --- | --- |
| `DIAMOND_URL` | `http://localhost:4000` | Your Diamond Insights address |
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

**Upload speed.** Needed upload = program bitrate × number of stream destinations (Diamond Insights
counts as one), plus 3 Mbps for snapshots and overhead, plus 20% headroom. A 4.5 Mbps program
sent to Diamond Insights and YouTube needs about 14.4 Mbps. Camera recordings upload after the game, so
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

**Quickest route:** on a fresh Ubuntu server, point your domain's DNS at it, copy this repo over,
and run `sudo deploy/install.sh diamondinsightsnetwork.com you@example.com "Your Name" "Your League"`.
It installs Docker, writes `.env` with new secrets, keeps video on an attached storage disk if it
finds one (the one disk mounted under `/mnt`, or pass a folder as a 5th argument), adds swap on
small servers, schedules nightly database backups (`deploy/backup.sh`, 14 days kept, beside the
video), caps container logs, starts everything behind https
(Caddy, with a Let's Encrypt certificate) and prints the first admin's welcome link. Run it again
to update: it pulls the latest code and restarts.
The steps below are the same thing by hand.

One Docker image runs the API, which also serves the built web app. The same image runs a second
time as the video worker. Database migrations run each time the API starts.

1. On a server with Docker (2+ CPU cores; transcoding is the heavy part), check out this repo and create `.env`:

   ```bash
   SESSION_SECRET=...                           # openssl rand -base64 48
   POSTGRES_PASSWORD=...                        # another random string
   WEB_ORIGIN=https://diamondinsightsnetwork.com    # the address people will use
   TRUST_PROXY=true                             # when behind a reverse proxy (below)
   ```

2. Start it, then create the league and its first admin:

   ```bash
   docker compose --profile full up -d --build
   docker compose exec api pnpm league:setup "Your League" you@example.com "Your Name"
   ```

   Open the welcome link it prints. To try Diamond Insights on your own computer, leave out `WEB_ORIGIN`
   and `TRUST_PROXY` and open http://localhost:4000.

3. Put an https reverse proxy in front of port 4000 (it listens on 127.0.0.1 only). Sign-in
   cookies are only sent over https in production, and the API refuses to start with an http
   `WEB_ORIGIN` other than localhost. Caddy does certificates for you:

   ```
   diamondinsightsnetwork.com {
     reverse_proxy 127.0.0.1:4000
   }
   ```

   With nginx, allow upload chunks and long-polls through:

   ```nginx
   client_max_body_size 64m;
   proxy_read_timeout 120s;
   proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   proxy_set_header X-Forwarded-Proto $scheme;
   ```

**Settings**

| Setting | Default | |
| --- | --- | --- |
| `DATABASE_URL` | local Postgres | Set for you by `docker-compose.yml` |
| `SESSION_SECRET` | (required in production) | 32+ random characters. Changing it signs everyone out |
| `WEB_ORIGIN` | `http://localhost:5173` | The public https address. Used in invite links and for CORS |
| `TRUST_PROXY` | `false` | `true` (or the proxy's address) behind a reverse proxy, so throttling sees real visitor addresses |
| `STORAGE_DIR` | `/data` in the image | Video, thumbnails and exports |
| `RUN_WORKER` | on | `false` on the API when a separate worker runs (as in `docker-compose.yml`) |
| `KEEP_ORIGINALS` | `true` | `false` deletes each upload's original once its 720p copy is made |
| `TIME_ZONE` | `America/Toronto` | The organization's time zone, for game dates burned into exported video |
| `API_BIND` | `127.0.0.1` | Compose only: the address port 4000 is published on |
| `MEDIA_DIR` | a Docker volume | Compose only: a folder (owned by uid 1000) to keep video in, e.g. on a storage disk |
| `DOMAIN` | | Compose `https` profile only: the domain Caddy serves and gets a certificate for |

**Storage.** Plan for about 1.3 GB per hour of video for the 720p playback copy, plus about
5 GB per hour for camcorder originals if you keep them (AVCHD at 1080p, measured on a real
game). A doubleheader from one camera is roughly 6 GB, or 25 GB with originals. Originals are
only used for full-quality downloads and reels; with `KEEP_ORIGINALS=false` those come from the
720p copy instead.

**Backups.** `deploy/install.sh` sets up a nightly database backup (`deploy/backup.sh`, kept 14
days, in `BACKUP_DIR`). Restore one with
`gunzip -c <file>.sql.gz | docker compose exec -T postgres psql -U diamond diamond`. To copy
backups off the server too, or if you set things up by hand:

```bash
docker compose exec -T postgres pg_dump -U diamond diamond | gzip > diamond-$(date +%F).sql.gz
docker run --rm -v amatuer-baseball-streaming_media:/data -v "$PWD":/backup busybox tar czf /backup/media-$(date +%F).tgz /data
```

The media volume is named after the checkout folder (`docker volume ls`). The database is small and worth backing up nightly. Media can be rebuilt only from the
originals, so if you drop them, keep a copy of the camcorder cards.

**Upgrading.** `git pull && docker compose --profile full up -d --build`. Migrations run on start.

**Health.** `GET /api/health` checks the database; the image's health check uses it.

CI (`.github/workflows/ci.yml`) runs the tests on every push, builds the image and starts it
against Postgres (unsafe settings refused, health check, security headers, the web app,
`league:setup`, FFmpeg), and runs `deploy/install.sh` on a fresh Ubuntu machine: https through
Caddy, signing in with the welcome link, the video folder, backups, log limits, then an update.

## Known limitations (v0.1)

- **No email yet.** Invite and password-reset links are copied and sent by an admin.
- **Camcorder file joins.** Where a camcorder splits a recording, about 0.4 s of video at the join is lost (the audio is continuous). Tagging and clips aren't affected.
- **One playback quality.** Video plays at 720p; there's no lower rendition for slow connections yet.
- **Single server.** Storage is local disk. It's laid out to move to S3/R2 later, but that isn't built.

## Keyboard shortcuts

- **Tagging:** `b` ball · `c` called strike · `s` swinging strike · `f` foul · `x` in play · `h` hit by pitch · `m` mark time · `u` undo
- **Player:** space play/pause · `,` `.` frame step · `r` replay · `1` `2` `3` speed · `←` `→` previous/next clip

## Not built yet (Phase 3)

- Dugout iPad live video
- Radar/tracking-data file imports (TrackMan, Rapsodo, Yakkertech CSV); TrackMan screenshots are read today
- Computer-vision pitch detection and automated camera framing
- A native tablet app (the tagging console runs in the tablet's browser today)
- Sending invites and password resets by email
- Adaptive-bitrate playback (several renditions)
- Object storage (S3/R2) and a CDN
