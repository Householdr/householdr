ALTER TABLE "members" ADD COLUMN "week_summary_of" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "week_summary_retry_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" ADD COLUMN "week_summary_since" timestamp with time zone;