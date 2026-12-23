ALTER TABLE "members" ADD COLUMN "reminders_email_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "occurrences" ADD COLUMN "listed_for" uuid;--> statement-breakpoint
ALTER TABLE "occurrences" ADD CONSTRAINT "occurrences_listed_for_members_id_fk" FOREIGN KEY ("listed_for") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;