CREATE TABLE "clip_players" (
	"clip_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "clip_players_clip_id_player_id_role_pk" PRIMARY KEY("clip_id","player_id","role")
);
--> statement-breakpoint
CREATE TABLE "clip_trims" (
	"game_id" uuid NOT NULL,
	"source_entry_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"start_delta_ms" integer DEFAULT 0 NOT NULL,
	"end_delta_ms" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "clip_trims_source_entry_id_kind_pk" PRIMARY KEY("source_entry_id","kind")
);
--> statement-breakpoint
CREATE TABLE "clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"source_entry_id" uuid,
	"pa_index" integer,
	"title" text NOT NULL,
	"auto" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dev_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"metric" text NOT NULL,
	"value" real NOT NULL,
	"unit" text NOT NULL,
	"source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fields" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"league_id" uuid NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"field_id" uuid,
	"scheduled_at" timestamp with time zone NOT NULL,
	"away_team_id" uuid NOT NULL,
	"home_team_id" uuid NOT NULL,
	"recording_type" text DEFAULT 'game' NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"lineups" jsonb,
	"away_score" integer DEFAULT 0 NOT NULL,
	"home_score" integer DEFAULT 0 NOT NULL,
	"inning" integer DEFAULT 1 NOT NULL,
	"half" text DEFAULT 'top' NOT NULL,
	"log_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leagues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"seq" double precision NOT NULL,
	"kind" text NOT NULL,
	"type" text NOT NULL,
	"outcome" text,
	"moves" jsonb,
	"rbi" smallint,
	"runs_count_on_third_out" boolean,
	"team" text,
	"slot" smallint,
	"player_id" uuid,
	"position" text,
	"replace_runner_on" smallint,
	"pitch_type" text,
	"velocity_mph" real,
	"zone_x" real,
	"zone_y" real,
	"batted_ball_type" text,
	"spray_angle" real,
	"spray_distance_ft" real,
	"fielder_ids" uuid[],
	"spin_rpm" real,
	"exit_velo_mph" real,
	"launch_angle" real,
	"video_time_ms" integer,
	"play_end_ms" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_entry_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"game_id" uuid NOT NULL,
	"action" text NOT NULL,
	"previous" jsonb NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"body" text NOT NULL,
	"visibility" text DEFAULT 'staff' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pitches" (
	"entry_id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"pa_index" integer NOT NULL,
	"pitch_of_pa" smallint NOT NULL,
	"pitch_of_game" smallint NOT NULL,
	"batter_id" uuid NOT NULL,
	"pitcher_id" uuid NOT NULL,
	"catcher_id" uuid,
	"batting_team_id" uuid NOT NULL,
	"batter_hand" text,
	"pitcher_hand" text,
	"result" text NOT NULL,
	"is_strike" boolean NOT NULL,
	"inning" smallint NOT NULL,
	"half" text NOT NULL,
	"balls" smallint NOT NULL,
	"strikes" smallint NOT NULL,
	"outs" smallint NOT NULL,
	"bases_mask" smallint NOT NULL,
	"pitch_type" text,
	"velocity_mph" real,
	"zone_x" real,
	"zone_y" real,
	"batted_ball_type" text,
	"spray_angle" real,
	"spray_distance_ft" real,
	"outcome" text,
	"video_time_ms" integer
);
--> statement-breakpoint
CREATE TABLE "plate_appearances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"pa_index" integer NOT NULL,
	"batting_team_id" uuid NOT NULL,
	"fielding_team_id" uuid NOT NULL,
	"batter_id" uuid NOT NULL,
	"pitcher_id" uuid NOT NULL,
	"inning" smallint NOT NULL,
	"half" text NOT NULL,
	"outs_before" smallint NOT NULL,
	"bases_mask" smallint NOT NULL,
	"score_batting" smallint NOT NULL,
	"score_fielding" smallint NOT NULL,
	"outcome" text,
	"rbi" smallint DEFAULT 0 NOT NULL,
	"pitch_count" smallint NOT NULL,
	"end_entry_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_game_batting" (
	"game_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"line" jsonb NOT NULL,
	CONSTRAINT "player_game_batting_game_id_player_id_pk" PRIMARY KEY("game_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "player_game_pitching" (
	"game_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"line" jsonb NOT NULL,
	CONSTRAINT "player_game_pitching_game_id_player_id_pk" PRIMARY KEY("game_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"birth_date" date,
	"bats" text,
	"throws" text,
	"primary_position" text,
	"positions" text[],
	"grad_year" integer,
	"height_in" integer,
	"weight_lb" integer,
	"school" text,
	"hometown" text,
	"bio" text,
	"consent_status" text DEFAULT 'pending' NOT NULL,
	"consent_at" timestamp with time zone,
	"consent_version" text,
	"external_share_approved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playlist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"playlist_id" uuid NOT NULL,
	"clip_id" uuid NOT NULL,
	"position" double precision NOT NULL,
	"angle" text,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "playlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'playlist' NOT NULL,
	"player_id" uuid,
	"visibility" text DEFAULT 'private' NOT NULL,
	"search" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "renders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"playlist_id" uuid,
	"clip_id" uuid,
	"angle" text DEFAULT 'cf' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"duration_ms" integer,
	"error" text,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "roster_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"jersey_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"league_id" uuid NOT NULL,
	"name" text NOT NULL,
	"year" integer NOT NULL,
	"innings_per_game" smallint DEFAULT 7 NOT NULL,
	"pitch_rules" jsonb,
	"clip_rules" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "share_links" (
	"token" text PRIMARY KEY NOT NULL,
	"playlist_id" uuid,
	"player_id" uuid,
	"created_by" uuid NOT NULL,
	"recipient" text,
	"allow_download" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "share_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"season_id" uuid NOT NULL,
	"name" text NOT NULL,
	"short_name" text NOT NULL,
	"color" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_players" (
	"user_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"relation" text NOT NULL,
	CONSTRAINT "user_players_user_id_player_id_pk" PRIMARY KEY("user_id","player_id")
);
--> statement-breakpoint
CREATE TABLE "user_teams" (
	"user_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	CONSTRAINT "user_teams_user_id_team_id_pk" PRIMARY KEY("user_id","team_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "video_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"game_id" uuid NOT NULL,
	"angle" text NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"original_filename" text NOT NULL,
	"size_bytes" double precision DEFAULT 0 NOT NULL,
	"received_bytes" double precision DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"width" integer,
	"height" integer,
	"fps" real,
	"has_audio" boolean,
	"sprite_count" integer,
	"offset_ms" integer DEFAULT 0 NOT NULL,
	"segment_durations" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clip_players" ADD CONSTRAINT "clip_players_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clip_trims" ADD CONSTRAINT "clip_trims_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD CONSTRAINT "dev_metrics_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fields" ADD CONSTRAINT "fields_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_away_team_id_teams_id_fk" FOREIGN KEY ("away_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_home_team_id_teams_id_fk" FOREIGN KEY ("home_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pitches" ADD CONSTRAINT "pitches_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plate_appearances" ADD CONSTRAINT "plate_appearances_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_game_batting" ADD CONSTRAINT "player_game_batting_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_game_pitching" ADD CONSTRAINT "player_game_pitching_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_items" ADD CONSTRAINT "playlist_items_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_items" ADD CONSTRAINT "playlist_items_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlists" ADD CONSTRAINT "playlists_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlists" ADD CONSTRAINT "playlists_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renders" ADD CONSTRAINT "renders_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renders" ADD CONSTRAINT "renders_clip_id_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renders" ADD CONSTRAINT "renders_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_entries" ADD CONSTRAINT "roster_entries_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_entries" ADD CONSTRAINT "roster_entries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasons" ADD CONSTRAINT "seasons_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_views" ADD CONSTRAINT "share_views_token_share_links_token_fk" FOREIGN KEY ("token") REFERENCES "public"."share_links"("token") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_players" ADD CONSTRAINT "user_players_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_players" ADD CONSTRAINT "user_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_teams" ADD CONSTRAINT "user_teams_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_teams" ADD CONSTRAINT "user_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "video_assets_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clip_players_player" ON "clip_players" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "clips_game" ON "clips" USING btree ("game_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clips_auto_source" ON "clips" USING btree ("source_entry_id","kind") WHERE auto;--> statement-breakpoint
CREATE INDEX "dev_metrics_player" ON "dev_metrics" USING btree ("player_id","metric","measured_on");--> statement-breakpoint
CREATE INDEX "games_season" ON "games" USING btree ("season_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "jobs_ready" ON "jobs" USING btree ("status","run_at") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "log_game_seq" ON "log_entries" USING btree ("game_id","seq");--> statement-breakpoint
CREATE INDEX "notes_target" ON "notes" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "pitches_batter" ON "pitches" USING btree ("batter_id");--> statement-breakpoint
CREATE INDEX "pitches_pitcher" ON "pitches" USING btree ("pitcher_id");--> statement-breakpoint
CREATE INDEX "pitches_game" ON "pitches" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "pa_game" ON "plate_appearances" USING btree ("game_id","pa_index");--> statement-breakpoint
CREATE INDEX "pa_batter" ON "plate_appearances" USING btree ("batter_id");--> statement-breakpoint
CREATE INDEX "pa_pitcher" ON "plate_appearances" USING btree ("pitcher_id");--> statement-breakpoint
CREATE INDEX "pgb_player" ON "player_game_batting" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "pgp_player" ON "player_game_pitching" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "playlist_items_pl" ON "playlist_items" USING btree ("playlist_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "roster_team_player" ON "roster_entries" USING btree ("team_id","player_id");--> statement-breakpoint
CREATE INDEX "assets_game" ON "video_assets" USING btree ("game_id");