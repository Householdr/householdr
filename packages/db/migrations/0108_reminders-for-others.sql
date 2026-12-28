ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_id";--> statement-breakpoint
ALTER TABLE "occurrences" ADD COLUMN "settled_for" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "occurrences" ADD COLUMN "listed_to" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "occurrences_listed_to" ON "occurrences" USING btree ("household_id") WHERE "occurrences"."listed_to" <> '{}';--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_id" CHECK ("notifications"."kind" in ('membership.ended', 'guardianship.ended', 'member.came-of-age', 'reminder.due') or "notifications"."subject_id" is null);--> statement-breakpoint
-- Those listed so far, which only the column before it says.
UPDATE "occurrences" SET "listed_to" = array["listed_for"] WHERE "listed_for" IS NOT NULL;
