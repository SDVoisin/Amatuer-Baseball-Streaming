CREATE TABLE "biomech_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"player_id" uuid NOT NULL,
	"dev_video_id" uuid,
	"movement" text NOT NULL,
	"side" text NOT NULL,
	"view" text DEFAULT 'side' NOT NULL,
	"recorded_on" date NOT NULL,
	"title" text,
	"notes" text,
	"fps" double precision NOT NULL,
	"track" jsonb NOT NULL,
	"events" jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"model" text NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "biomech_analyses" ADD CONSTRAINT "biomech_analyses_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biomech_analyses" ADD CONSTRAINT "biomech_analyses_dev_video_id_dev_videos_id_fk" FOREIGN KEY ("dev_video_id") REFERENCES "public"."dev_videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biomech_analyses" ADD CONSTRAINT "biomech_analyses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "biomech_player_date" ON "biomech_analyses" USING btree ("player_id","recorded_on");