CREATE TABLE "stat_sheet_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"player_id" uuid,
	"name" text NOT NULL,
	"jersey" text,
	"values" jsonb NOT NULL,
	"total" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stat_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"team_name" text NOT NULL,
	"season_label" text NOT NULL,
	"kind" text NOT NULL,
	"source" text DEFAULT 'gamechanger' NOT NULL,
	"columns" jsonb NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stat_sheet_rows" ADD CONSTRAINT "stat_sheet_rows_sheet_id_stat_sheets_id_fk" FOREIGN KEY ("sheet_id") REFERENCES "public"."stat_sheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stat_sheet_rows" ADD CONSTRAINT "stat_sheet_rows_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stat_sheets" ADD CONSTRAINT "stat_sheets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stat_sheet_rows_sheet" ON "stat_sheet_rows" USING btree ("sheet_id","position");--> statement-breakpoint
CREATE INDEX "stat_sheet_rows_player" ON "stat_sheet_rows" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "stat_sheets_season" ON "stat_sheets" USING btree ("season_label");