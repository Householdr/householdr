ALTER TABLE "notifications" DROP CONSTRAINT "notifications_in_app_only";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "same_day_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "counted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_same_day_after" ON "notifications" USING btree ("household_id","same_day_after") WHERE "notifications"."same_day_after" is not null;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_in_app_only" CHECK ("notifications"."kind" <> 'membership.ended' or ("notifications"."push_after" is null and "notifications"."email_after" is null and "notifications"."same_day_after" is null));