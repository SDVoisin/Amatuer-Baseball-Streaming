CREATE TABLE "cameras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"field_id" uuid NOT NULL,
	"name" text NOT NULL,
	"angle" text NOT NULL,
	"input_url" text NOT NULL,
	"audio_source" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "field_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"field_server_id" uuid NOT NULL,
	"game_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"result" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "field_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"field_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_hint" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"status" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_servers_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "recording" jsonb;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "live" jsonb;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "control_lock_user_id" uuid;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "control_lock_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "overlay_key" text;--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "source" text DEFAULT 'upload' NOT NULL;--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "camera_id" uuid;--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cameras" ADD CONSTRAINT "cameras_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_commands" ADD CONSTRAINT "field_commands_field_server_id_field_servers_id_fk" FOREIGN KEY ("field_server_id") REFERENCES "public"."field_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_servers" ADD CONSTRAINT "field_servers_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "field_commands_pending" ON "field_commands" USING btree ("field_server_id","status");