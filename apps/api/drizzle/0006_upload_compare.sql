ALTER TABLE "dev_videos" ADD COLUMN "category" text DEFAULT 'development' NOT NULL;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD COLUMN "mark_ms" integer;--> statement-breakpoint
ALTER TABLE "dev_videos" ADD COLUMN "fps" double precision;