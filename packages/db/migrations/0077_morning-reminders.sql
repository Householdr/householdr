ALTER TABLE "assignments" ADD COLUMN "unlisted_on" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "reminders_email_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "occurrences" ADD COLUMN "listed_for" uuid;--> statement-breakpoint
ALTER TABLE "occurrences" ADD CONSTRAINT "occurrences_listed_for_members_id_fk" FOREIGN KEY ("listed_for") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignments_unlisted" ON "assignments" USING btree ("household_id") WHERE "assignments"."unlisted_on" is not null;--> statement-breakpoint
CREATE INDEX "occurrences_listed_for" ON "occurrences" USING btree ("listed_for") WHERE "occurrences"."listed_for" is not null;