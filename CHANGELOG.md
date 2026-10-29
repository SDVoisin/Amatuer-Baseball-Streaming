# Changelog

## 0.1.0 — first release

The first version meant for a real league: everything needed to set a league up from nothing,
film and stream games, log every pitch and get clips, stats, profiles and reels out of it.

**Games and video**
- Pitch-by-pitch tagging console with clips for every pitch, plate appearance, play and baserunning event, on every camera angle.
- Video search, playlists, player profiles with stats and charts, and recruiting reels rendered to MP4 with expiring share links.
- Camcorder uploads: resumable, and recordings split across several files (00034.MTS, 00035.MTS, …) play, tag and export as one continuous video.
- Live games through a field server at the ballpark: multi-camera recording, program switching from the Control room, a score bug fed by the pitch log, streaming to YouTube/Facebook/Twitch/RTMP/SRT with per-destination reconnects, instant replay on the field Wi-Fi, and automatic after-game uploads lined up on the game clock.

**League administration**
- `pnpm league:setup` creates a league and its first admin with a one-time welcome link.
- League page for seasons, teams and rosters (paste from a spreadsheet); fields; scheduling, editing, postponing and cancelling games; a setup checklist on the Games page.
- People page: invite users by role, link them to teams and players, disable accounts, issue password-reset links. Account page for your own name and password.

**Running it**
- Docker image (non-root, health check) and `docker-compose.yml` for the API, worker and Postgres; migrations run on start.
- Refuses to start in production with a weak `SESSION_SECRET` or a non-https `WEB_ORIGIN`. Security headers and a content security policy, sign-in throttling, signed expiring media URLs.
- `KEEP_ORIGINALS=false` to drop camcorder originals after processing.
- Works on phones and tablets.

**Tested on real footage.** A September 2026 17U doubleheader recorded on a Panasonic camcorder, run both as a live game through the field server and as an after-game upload. Every pitch clip and plate-appearance clip was checked against a hand-cut index, and clips across camcorder file joins play without a stall.

**Known limitations** are listed in the README.
