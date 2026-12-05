/**
 * Database schema.
 *
 * Source-of-truth tables: league structure, players, games, video assets and the game LOG
 * (log_entries). Derived tables (plate_appearances, pitches, clips, clip_players and the per-game
 * stat lines) are rebuilt from the log by `rebuildGame()` whenever the log changes, so video and
 * numbers can never disagree.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { BattingLine, FieldServerStatus, Lineups, LiveState, PitchingLine, RecordingConfig, RunnerMove } from "@diamond/shared";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ─── People and access ──────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Null until the person opens their invite link and chooses a password. */
  passwordHash: text("password_hash"),
  /** admin | operator | coach | player | parent | recruiter */
  role: text("role").notNull(),
  /** Set when an admin switches the account off; it can't sign in. */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * One-time links for setting a password: an invite for a new account, or a reset an admin
 * issues. Only a hash of the token is stored.
 */
export const userTokens = pgTable("user_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** invite | reset */
  purpose: text("purpose").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/** Which teams a coach or operator works with. */
export const userTeams = pgTable(
  "user_teams",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.teamId] })],
);

/** Links a player account or a parent/guardian account to a player profile. */
export const userPlayers = pgTable(
  "user_players",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** self | guardian */
    relation: text("relation").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.playerId] })],
);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

// ─── League structure ───────────────────────────────────────────────────────

export const leagues = pgTable("leagues", {
  id: id(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const seasons = pgTable("seasons", {
  id: id(),
  leagueId: uuid("league_id")
    .notNull()
    .references(() => leagues.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  year: integer("year").notNull(),
  /** Regulation length, used for ERA and per-9 rates. */
  inningsPerGame: smallint("innings_per_game").notNull().default(7),
  /** League pitch-count rules: [{ maxAge, dailyMax, restDays: [{ minPitches, days }] }] */
  pitchRules: jsonb("pitch_rules"),
  /** Overrides for clip windows (see ClipRules). */
  clipRules: jsonb("clip_rules"),
  createdAt: createdAt(),
});

export const teams = pgTable("teams", {
  id: id(),
  seasonId: uuid("season_id")
    .notNull()
    .references(() => seasons.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  shortName: text("short_name").notNull(),
  color: text("color"),
  createdAt: createdAt(),
});

export const players = pgTable("players", {
  id: id(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  birthDate: date("birth_date"),
  /** L | R | S */
  bats: text("bats"),
  /** L | R */
  throws: text("throws"),
  primaryPosition: text("primary_position"),
  positions: text("positions").array(),
  gradYear: integer("grad_year"),
  heightIn: integer("height_in"),
  weightLb: integer("weight_lb"),
  school: text("school"),
  hometown: text("hometown"),
  bio: text("bio"),
  /** Guardian consent for filming/storage: none | pending | granted | revoked */
  consentStatus: text("consent_status").notNull().default("pending"),
  consentAt: timestamp("consent_at", { withTimezone: true }),
  consentVersion: text("consent_version"),
  /** Guardian approved sharing outside the league (recruiting links). */
  externalShareApproved: boolean("external_share_approved").notNull().default(false),
  /** Set when the player moves on from GLC: they stay in the system as an alumnus. */
  alumniYear: integer("alumni_year"),
  /** Alumni: where they play or study now, e.g. "University of Kentucky" or "Toronto Blue Jays (A)". */
  nowAt: text("now_at"),
  createdAt: createdAt(),
});

export const rosterEntries = pgTable(
  "roster_entries",
  {
    id: id(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    jerseyNumber: text("jersey_number"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("roster_team_player").on(t.teamId, t.playerId)],
);

export const fields = pgTable("fields", {
  id: id(),
  leagueId: uuid("league_id")
    .notNull()
    .references(() => leagues.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  address: text("address"),
  /** Camera layout and network notes. */
  notes: text("notes"),
  createdAt: createdAt(),
});

// ─── Field equipment (Phase 2) ──────────────────────────────────────────────

/** The PC at a field that runs the cameras, stream and recordings. */
export const fieldServers = pgTable("field_servers", {
  id: id(),
  fieldId: uuid("field_id")
    .notNull()
    .references(() => fields.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  /** SHA-256 of the device token; the token itself is shown once when the server is added. */
  tokenHash: text("token_hash").notNull().unique(),
  tokenHint: text("token_hint").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  status: jsonb("status").$type<FieldServerStatus>(),
  createdAt: createdAt(),
});

export const cameras = pgTable("cameras", {
  id: id(),
  fieldId: uuid("field_id")
    .notNull()
    .references(() => fields.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  /** cf | high_home | open_1b | open_3b | other */
  angle: text("angle").notNull(),
  /** rtsp://…, srt://…, v4l2:/dev/video0, decklink:…, test:… (see ffmpegInputArgs) */
  inputUrl: text("input_url").notNull(),
  /** This camera's microphone feeds the stream audio. */
  audioSource: boolean("audio_source").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: createdAt(),
});

/** Control-room commands waiting for (or answered by) a field server. */
export const fieldCommands = pgTable(
  "field_commands",
  {
    id: id(),
    fieldServerId: uuid("field_server_id")
      .notNull()
      .references(() => fieldServers.id, { onDelete: "cascade" }),
    gameId: uuid("game_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    /** queued | sent | done | failed */
    status: text("status").notNull().default("queued"),
    result: jsonb("result"),
    createdBy: uuid("created_by"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [index("field_commands_pending").on(t.fieldServerId, t.status)],
);

// ─── Games and video ────────────────────────────────────────────────────────

export const games = pgTable(
  "games",
  {
    id: id(),
    seasonId: uuid("season_id")
      .notNull()
      .references(() => seasons.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id").references(() => fields.id, { onDelete: "set null" }),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    awayTeamId: uuid("away_team_id")
      .notNull()
      .references(() => teams.id),
    homeTeamId: uuid("home_team_id")
      .notNull()
      .references(() => teams.id),
    /** game | practice | bullpen | scrimmage */
    recordingType: text("recording_type").notNull().default("game"),
    /** scheduled | live | tagging | ready | final */
    status: text("status").notNull().default("scheduled"),
    lineups: jsonb("lineups").$type<Lineups>(),
    // Cached from the latest replay, for lists.
    awayScore: integer("away_score").notNull().default(0),
    homeScore: integer("home_score").notNull().default(0),
    inning: integer("inning").notNull().default(1),
    half: text("half").notNull().default("top"),
    /** Set when the latest log can't be replayed (shown to the operator). */
    logError: text("log_error"),
    /** Phase 2: how the field server records and streams this game (stream keys encrypted). */
    recording: jsonb("recording").$type<RecordingConfig>(),
    /** Phase 2: live production state (status, program camera, destinations, uploads). */
    live: jsonb("live").$type<LiveState>(),
    /** Control-room lock: one operator at a time. */
    controlLockUserId: uuid("control_lock_user_id"),
    controlLockAt: timestamp("control_lock_at", { withTimezone: true }),
    /** Secret for the OBS overlay URL. */
    overlayKey: text("overlay_key"),
    createdAt: createdAt(),
  },
  (t) => [index("games_season").on(t.seasonId, t.scheduledAt)],
);

export const videoAssets = pgTable(
  "video_assets",
  {
    id: id(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    /** cf | high_home | open_1b | open_3b | other */
    angle: text("angle").notNull(),
    /** uploading | uploaded | processing | ready | failed */
    status: text("status").notNull().default("uploading"),
    originalFilename: text("original_filename").notNull(),
    sizeBytes: doublePrecision("size_bytes").notNull().default(0),
    receivedBytes: doublePrecision("received_bytes").notNull().default(0),
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    fps: real("fps"),
    hasAudio: boolean("has_audio"),
    spriteCount: integer("sprite_count"),
    /** Where the file's first frame sits on the game clock (ms). */
    offsetMs: integer("offset_ms").notNull().default(0),
    /**
     * This file continues straight on from another file from the same camera (a camcorder splits
     * a long recording into several files). Its offset is set from that file's length.
     */
    followsAssetId: uuid("follows_asset_id").references((): AnyPgColumn => videoAssets.id, { onDelete: "set null" }),
    /** True until the file it follows has been processed and this one can be placed on the game clock. */
    offsetPending: boolean("offset_pending").notNull().default(false),
    /** upload | live (program feed pushed from the field) | field_iso (camera recording from the field) */
    source: text("source").notNull().default("upload"),
    cameraId: uuid("camera_id"),
    /** Server time the recording started (live and field recordings). */
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** Segment durations (seconds) of the HLS rendition, for building clip playlists. */
    segmentDurations: jsonb("segment_durations").$type<number[]>(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("assets_game").on(t.gameId)],
);

/**
 * THE GAME LOG. Ordered by `seq`; replaying it produces everything else.
 * Pitch-detail columns are stored here so they survive rebuilds.
 */
export const logEntries = pgTable(
  "log_entries",
  {
    id: id(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    /** Sort key; fractional so an entry can be inserted between two others. */
    seq: doublePrecision("seq").notNull(),
    /** pitch | pa_result | event */
    kind: text("kind").notNull(),
    /** Pitch result, or event type. */
    type: text("type").notNull(),
    outcome: text("outcome"),
    moves: jsonb("moves").$type<RunnerMove[]>(),
    rbi: smallint("rbi"),
    runsCountOnThirdOut: boolean("runs_count_on_third_out"),
    // Event details
    team: text("team"),
    slot: smallint("slot"),
    playerId: uuid("player_id"),
    position: text("position"),
    replaceRunnerOn: smallint("replace_runner_on"),
    // Pitch details
    pitchType: text("pitch_type"),
    velocityMph: real("velocity_mph"),
    zoneX: real("zone_x"),
    zoneY: real("zone_y"),
    battedBallType: text("batted_ball_type"),
    sprayAngle: real("spray_angle"),
    sprayDistanceFt: real("spray_distance_ft"),
    fielderIds: uuid("fielder_ids").array(),
    spinRpm: real("spin_rpm"),
    exitVeloMph: real("exit_velo_mph"),
    launchAngle: real("launch_angle"),
    /** Game-clock times (ms). */
    videoTimeMs: integer("video_time_ms"),
    playEndMs: integer("play_end_ms"),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("log_game_seq").on(t.gameId, t.seq)],
);

/** Audit trail: every edit or removal of a log entry keeps the previous version here. */
export const logEntryHistory = pgTable("log_entry_history", {
  id: id(),
  entryId: uuid("entry_id").notNull(),
  gameId: uuid("game_id").notNull(),
  /** update | delete */
  action: text("action").notNull(),
  previous: jsonb("previous").notNull(),
  changedBy: uuid("changed_by"),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Derived tables (rebuilt from the log) ──────────────────────────────────

export const plateAppearances = pgTable(
  "plate_appearances",
  {
    id: id(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    paIndex: integer("pa_index").notNull(),
    battingTeamId: uuid("batting_team_id").notNull(),
    fieldingTeamId: uuid("fielding_team_id").notNull(),
    batterId: uuid("batter_id").notNull(),
    pitcherId: uuid("pitcher_id").notNull(),
    inning: smallint("inning").notNull(),
    half: text("half").notNull(),
    outsBefore: smallint("outs_before").notNull(),
    basesMask: smallint("bases_mask").notNull(),
    scoreBatting: smallint("score_batting").notNull(),
    scoreFielding: smallint("score_fielding").notNull(),
    outcome: text("outcome"),
    rbi: smallint("rbi").notNull().default(0),
    pitchCount: smallint("pitch_count").notNull(),
    endEntryId: uuid("end_entry_id").notNull(),
  },
  (t) => [
    index("pa_game").on(t.gameId, t.paIndex),
    index("pa_batter").on(t.batterId),
    index("pa_pitcher").on(t.pitcherId),
  ],
);

export const pitches = pgTable(
  "pitches",
  {
    /** Same id as the pitch's log entry. */
    entryId: uuid("entry_id").primaryKey(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    paIndex: integer("pa_index").notNull(),
    pitchOfPa: smallint("pitch_of_pa").notNull(),
    pitchOfGame: smallint("pitch_of_game").notNull(),
    batterId: uuid("batter_id").notNull(),
    pitcherId: uuid("pitcher_id").notNull(),
    catcherId: uuid("catcher_id"),
    battingTeamId: uuid("batting_team_id").notNull(),
    batterHand: text("batter_hand"),
    pitcherHand: text("pitcher_hand"),
    result: text("result").notNull(),
    isStrike: boolean("is_strike").notNull(),
    inning: smallint("inning").notNull(),
    half: text("half").notNull(),
    balls: smallint("balls").notNull(),
    strikes: smallint("strikes").notNull(),
    outs: smallint("outs").notNull(),
    basesMask: smallint("bases_mask").notNull(),
    pitchType: text("pitch_type"),
    velocityMph: real("velocity_mph"),
    zoneX: real("zone_x"),
    zoneY: real("zone_y"),
    battedBallType: text("batted_ball_type"),
    sprayAngle: real("spray_angle"),
    sprayDistanceFt: real("spray_distance_ft"),
    /** PA outcome, set on the pitch that ended the plate appearance. */
    outcome: text("outcome"),
    videoTimeMs: integer("video_time_ms"),
  },
  (t) => [
    index("pitches_batter").on(t.batterId),
    index("pitches_pitcher").on(t.pitcherId),
    index("pitches_game").on(t.gameId),
  ],
);

export const clips = pgTable(
  "clips",
  {
    id: id(),
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    /** pitch | plate_appearance | defense | baserunning | manual */
    kind: text("kind").notNull(),
    /** Game-clock window (ms), after any operator trim. */
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    sourceEntryId: uuid("source_entry_id"),
    paIndex: integer("pa_index"),
    title: text("title").notNull(),
    auto: boolean("auto").notNull().default(true),
    createdBy: uuid("created_by"),
    createdAt: createdAt(),
  },
  (t) => [
    index("clips_game").on(t.gameId),
    // Auto clips keep the same id across rebuilds, so playlists that use them survive a re-tag.
    uniqueIndex("clips_auto_source").on(t.sourceEntryId, t.kind).where(sql`auto`),
  ],
);

export const clipPlayers = pgTable(
  "clip_players",
  {
    clipId: uuid("clip_id")
      .notNull()
      .references(() => clips.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").notNull(),
    /** batter | pitcher | catcher | fielder | runner */
    role: text("role").notNull(),
  },
  (t) => [primaryKey({ columns: [t.clipId, t.playerId, t.role] }), index("clip_players_player").on(t.playerId)],
);

/** Operator trims survive rebuilds: keyed by the clip's source entry and kind. */
export const clipTrims = pgTable(
  "clip_trims",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    sourceEntryId: uuid("source_entry_id").notNull(),
    kind: text("kind").notNull(),
    startDeltaMs: integer("start_delta_ms").notNull().default(0),
    endDeltaMs: integer("end_delta_ms").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.sourceEntryId, t.kind] })],
);

export const playerGameBatting = pgTable(
  "player_game_batting",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").notNull(),
    teamId: uuid("team_id").notNull(),
    line: jsonb("line").$type<BattingLine>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.playerId] }), index("pgb_player").on(t.playerId)],
);

export const playerGamePitching = pgTable(
  "player_game_pitching",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    playerId: uuid("player_id").notNull(),
    teamId: uuid("team_id").notNull(),
    line: jsonb("line").$type<PitchingLine>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.playerId] }), index("pgp_player").on(t.playerId)],
);

// ─── Playlists, reels, sharing ──────────────────────────────────────────────

export const playlists = pgTable("playlists", {
  id: id(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  /** playlist | reel */
  kind: text("kind").notNull().default("playlist"),
  /** For reels: the player the reel is about. */
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  /** private | team | league */
  visibility: text("visibility").notNull().default("private"),
  /** Saved search, if the playlist was created from filters. */
  search: jsonb("search"),
  createdAt: createdAt(),
});

export const playlistItems = pgTable(
  "playlist_items",
  {
    id: id(),
    playlistId: uuid("playlist_id")
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    clipId: uuid("clip_id")
      .notNull()
      .references(() => clips.id, { onDelete: "cascade" }),
    position: doublePrecision("position").notNull(),
    angle: text("angle"),
    note: text("note"),
  },
  (t) => [index("playlist_items_pl").on(t.playlistId, t.position)],
);

export const shareLinks = pgTable("share_links", {
  /** Random token, also the URL. */
  token: text("token").primaryKey(),
  playlistId: uuid("playlist_id").references(() => playlists.id, { onDelete: "cascade" }),
  playerId: uuid("player_id").references(() => players.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  recipient: text("recipient"),
  allowDownload: boolean("allow_download").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const shareViews = pgTable("share_views", {
  id: id(),
  token: text("token")
    .notNull()
    .references(() => shareLinks.token, { onDelete: "cascade" }),
  viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
  userAgent: text("user_agent"),
});

export const notes = pgTable(
  "notes",
  {
    id: id(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** clip | player | game */
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    body: text("body").notNull(),
    /** staff | player */
    visibility: text("visibility").notNull().default("staff"),
    createdAt: createdAt(),
  },
  (t) => [index("notes_target").on(t.targetType, t.targetId)],
);

/** Development measurements over time (bullpen velo, exit velo, 60-yd, pop time...). */
/** A testing day, combine or bolt test: results entered for many players at once. */
export const testEvents = pgTable(
  "test_events",
  {
    id: id(),
    name: text("name").notNull(),
    date: date("date").notNull(),
    /** testing | combine | bolt | other */
    kind: text("kind").notNull().default("testing"),
    /** Metric keys shown as columns when entering results, in order. */
    metrics: text("metrics").array().notNull().default(sql`'{}'::text[]`),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("test_events_date").on(t.date)],
);

/**
 * One measurement: a test result, a lift max (value = estimated 1RM, detail = the set), or a
 * one-off number. Results entered for a test event carry its id.
 */
export const devMetrics = pgTable(
  "dev_metrics",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    measuredOn: date("measured_on").notNull(),
    metric: text("metric").notNull(),
    value: real("value").notNull(),
    unit: text("unit").notNull(),
    source: text("source"),
    eventId: uuid("event_id").references(() => testEvents.id, { onDelete: "cascade" }),
    /** Lifts: { weight, reps }. */
    detail: jsonb("detail").$type<{ weight?: number; reps?: number; note?: string }>(),
    enteredBy: uuid("entered_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("dev_metrics_player").on(t.playerId, t.metric, t.measuredOn),
    index("dev_metrics_metric").on(t.metric, t.measuredOn),
    uniqueIndex("dev_metrics_event_cell").on(t.eventId, t.playerId, t.metric),
  ],
);

/** A TrackMan bullpen or hitting session, typed in from the TrackMan report. */
export const tmSessions = pgTable(
  "tm_sessions",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** bullpen | hitting */
    kind: text("kind").notNull(),
    date: date("date").notNull(),
    title: text("title"),
    /** Bullpens: one row per pitch type. */
    pitchTypes: jsonb("pitch_types").$type<Record<string, unknown>[]>().notNull().default(sql`'[]'::jsonb`),
    /** Hitting: the session summary. */
    hitting: jsonb("hitting").$type<Record<string, unknown>>(),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("tm_sessions_player").on(t.playerId, t.date), index("tm_sessions_date").on(t.date)],
);

/** Files attached to development records: TrackMan report screenshots and PDFs. */
export const devFiles = pgTable(
  "dev_files",
  {
    id: id(),
    /** tm_session */
    ownerType: text("owner_type").notNull(),
    ownerId: uuid("owner_id").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("dev_files_owner").on(t.ownerType, t.ownerId)],
);

/**
 * A development video on a player's profile (bullpen, swing, lift). Stored and streamed like a
 * game file (assets/<id>/…), but belongs to a player rather than a game.
 */
export const devVideos = pgTable(
  "dev_videos",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    /** pitching | hitting | fielding | catching | strength | other */
    kind: text("kind").notNull(),
    /** development (training, bullpens, cage work) | highlight (clipped game highlights, e.g. last season's) */
    category: text("category").notNull().default("development"),
    /** Also visible to the player and their parents; otherwise staff only. */
    shared: boolean("shared").notNull().default(false),
    /** The key moment (contact, release…) in ms from the start, used to line videos up when comparing. */
    markMs: integer("mark_ms"),
    fps: doublePrecision("fps"),
    title: text("title").notNull(),
    recordedOn: date("recorded_on").notNull(),
    notes: text("notes"),
    tmSessionId: uuid("tm_session_id").references(() => tmSessions.id, { onDelete: "set null" }),
    /** uploading | uploaded | processing | ready | failed */
    status: text("status").notNull().default("uploading"),
    originalFilename: text("original_filename").notNull(),
    sizeBytes: doublePrecision("size_bytes").notNull(),
    receivedBytes: doublePrecision("received_bytes").notNull().default(0),
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    hasAudio: boolean("has_audio"),
    spriteCount: integer("sprite_count"),
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("dev_videos_player").on(t.playerId, t.recordedOn)],
);

/** Rendered MP4 outputs (downloads, recruiting reels). */
export const renders = pgTable("renders", {
  id: id(),
  playlistId: uuid("playlist_id").references(() => playlists.id, { onDelete: "cascade" }),
  clipId: uuid("clip_id").references(() => clips.id, { onDelete: "cascade" }),
  angle: text("angle").notNull().default("cf"),
  /** standard | pitch_chart (at-bats side by side with a strike-zone chart) */
  layout: text("layout").notNull().default("standard"),
  /** queued | running | done | failed */
  status: text("status").notNull().default("queued"),
  durationMs: integer("duration_ms"),
  error: text("error"),
  requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

// ─── Background jobs (Postgres-backed queue) ───────────────────────────────

export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    /** queued | running | done | failed */
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [index("jobs_ready").on(t.status, t.runAt).where(sql`status = 'queued'`)],
);

/**
 * A past season's team stat table pasted in from GameChanger (or any spreadsheet), kept as a
 * reference exactly as it was shown. Columns are the sheet's headings in order.
 */
export const statSheets = pgTable(
  "stat_sheets",
  {
    id: id(),
    title: text("title").notNull(),
    /** As written on the sheet, e.g. "17U" (the team may not exist in this system). */
    teamName: text("team_name").notNull(),
    /** e.g. "2025" or "2025 summer" */
    seasonLabel: text("season_label").notNull(),
    /** batting | pitching | fielding | mixed */
    kind: text("kind").notNull(),
    /** gamechanger | other */
    source: text("source").notNull().default("gamechanger"),
    /** [{ label, group }] */
    columns: jsonb("columns").notNull(),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("stat_sheets_season").on(t.seasonLabel)],
);

/** One line of a stat sheet: a player (linked when we know who it is) or the team totals. */
export const statSheetRows = pgTable(
  "stat_sheet_rows",
  {
    id: id(),
    sheetId: uuid("sheet_id")
      .notNull()
      .references(() => statSheets.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    playerId: uuid("player_id").references(() => players.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    jersey: text("jersey"),
    /** The cells in column order, as text. */
    values: jsonb("values").notNull(),
    total: boolean("total").notNull().default(false),
  },
  (t) => [index("stat_sheet_rows_sheet").on(t.sheetId, t.position), index("stat_sheet_rows_player").on(t.playerId)],
);

// ─── Training programs ──────────────────────────────────────────────────────

/** Exercises with their demo video and coaching notes, from the program workbook's library. */
export const exerciseLibrary = pgTable(
  "exercise_library",
  {
    id: id(),
    name: text("name").notNull(),
    /** lifting | other (warm-up, speed and conditioning routines) */
    category: text("category").notNull().default("lifting"),
    link: text("link"),
    notes: text("notes"),
    defaultSets: text("default_sets"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("exercise_library_name").on(sql`lower(${t.name})`)],
);

/**
 * A training program: blocks of weeks, each with training days of exercises and a prescription
 * per week (see ProgramBody). Kept as one document; ids inside it are stable so logs survive edits.
 */
export const programs = pgTable("programs", {
  id: id(),
  name: text("name").notNull(),
  description: text("description"),
  notes: text("notes"),
  warmup: jsonb("warmup").notNull().default(sql`'[]'::jsonb`),
  blocks: jsonb("blocks").notNull().default(sql`'[]'::jsonb`),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

/** The program a player is on, and when they started its first week. One at a time. */
export const programAssignments = pgTable("program_assignments", {
  playerId: uuid("player_id")
    .primaryKey()
    .references(() => players.id, { onDelete: "cascade" }),
  programId: uuid("program_id")
    .notNull()
    .references(() => programs.id, { onDelete: "cascade" }),
  startDate: date("start_date").notNull(),
  assignedBy: uuid("assigned_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/** One exercise in one week of a program, as the player did it: weight used and RPE. */
export const programLogs = pgTable(
  "program_logs",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    programId: uuid("program_id")
      .notNull()
      .references(() => programs.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    exerciseId: text("exercise_id").notNull(),
    week: smallint("week").notNull(),
    date: date("date").notNull(),
    /** Copied when logged, so history reads right after the program is edited. */
    exercise: text("exercise").notNull(),
    prescription: text("prescription").notNull().default(""),
    weight: real("weight"),
    sets: smallint("sets"),
    reps: real("reps"),
    rpe: real("rpe"),
    done: boolean("done").notNull().default(true),
    /** sets × reps × weight, worked out when saved. */
    volume: real("volume"),
    note: text("note"),
    loggedBy: uuid("logged_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("program_logs_cell").on(t.playerId, t.exerciseId, t.week),
    index("program_logs_player_date").on(t.playerId, t.date),
  ],
);

/** One training day in one week: how long it took and how hard it was overall (session RPE). */
export const programSessions = pgTable(
  "program_sessions",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    programId: uuid("program_id")
      .notNull()
      .references(() => programs.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    dayId: text("day_id").notNull(),
    week: smallint("week").notNull(),
    date: date("date").notNull(),
    title: text("title").notNull().default(""),
    minutes: smallint("minutes"),
    rpe: real("rpe"),
    notes: text("notes"),
    loggedBy: uuid("logged_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("program_sessions_cell").on(t.playerId, t.dayId, t.week),
    index("program_sessions_player_date").on(t.playerId, t.date),
  ],
);

// ─── Biomechanics ───────────────────────────────────────────────────────────

/**
 * A markerless biomechanics analysis of one pitch or swing: the body landmarks tracked from video
 * (in the browser), the key moments and the metrics. See packages/shared/src/biomech.ts.
 */
export const biomechAnalyses = pgTable(
  "biomech_analyses",
  {
    id: id(),
    playerId: uuid("player_id")
      .notNull()
      .references(() => players.id, { onDelete: "cascade" }),
    devVideoId: uuid("dev_video_id").references(() => devVideos.id, { onDelete: "set null" }),
    /** pitch | swing */
    movement: text("movement").notNull(),
    /** Throwing hand, or the side they bat from. */
    side: text("side").notNull(),
    /** Where the camera was: side | back | front. */
    view: text("view").notNull().default("side"),
    recordedOn: date("recorded_on").notNull(),
    title: text("title"),
    notes: text("notes"),
    fps: doublePrecision("fps").notNull(),
    /** { times, aspect, data }: the tracked landmarks, packed. */
    track: jsonb("track").notNull(),
    /** Frame index of each key moment. */
    events: jsonb("events").notNull(),
    metrics: jsonb("metrics").notNull(),
    model: text("model").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [index("biomech_player_date").on(t.playerId, t.recordedOn)],
);
