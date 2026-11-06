CREATE TABLE "dev_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dev_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"recorded_on" date NOT NULL,
	"notes" text,
	"tm_session_id" uuid,
	"status" text DEFAULT 'uploading' NOT NULL,
	"original_filename" text NOT NULL,
	"size_bytes" double precision NOT NULL,
	"received_bytes" double precision DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"width" integer,
	"height" integer,
	"has_audio" boolean,
	"sprite_count" integer,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"date" date NOT NULL,
	"kind" text DEFAULT 'testing' NOT NULL,
	"metrics" text[] DEFAULT '{}'::text[] NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tm_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"date" date NOT NULL,
	"title" text,
	"pitch_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hitting" jsonb,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD COLUMN "event_id" uuid;--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD COLUMN "detail" jsonb;--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD COLUMN "entered_by" uuid;--> statement-breakpoint
ALTER TABLE "dev_files" ADD CONSTRAINT "dev_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD CONSTRAINT "dev_videos_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD CONSTRAINT "dev_videos_tm_session_id_tm_sessions_id_fk" FOREIGN KEY ("tm_session_id") REFERENCES "public"."tm_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD CONSTRAINT "dev_videos_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_events" ADD CONSTRAINT "test_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tm_sessions" ADD CONSTRAINT "tm_sessions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tm_sessions" ADD CONSTRAINT "tm_sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dev_files_owner" ON "dev_files" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "dev_videos_player" ON "dev_videos" USING btree ("player_id","recorded_on");--> statement-breakpoint
CREATE INDEX "test_events_date" ON "test_events" USING btree ("date");--> statement-breakpoint
CREATE INDEX "tm_sessions_player" ON "tm_sessions" USING btree ("player_id","date");--> statement-breakpoint
CREATE INDEX "tm_sessions_date" ON "tm_sessions" USING btree ("date");--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD CONSTRAINT "dev_metrics_event_id_test_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."test_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dev_metrics" ADD CONSTRAINT "dev_metrics_entered_by_users_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dev_metrics_metric" ON "dev_metrics" USING btree ("metric","measured_on");--> statement-breakpoint
CREATE UNIQUE INDEX "dev_metrics_event_cell" ON "dev_metrics" USING btree ("event_id","player_id","metric");