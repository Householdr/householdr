ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "warning_queued_on" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "deletion_day" date;--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD COLUMN "household_id" uuid;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD COLUMN "warning_queued_on" date;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD COLUMN "deletion_day" date;--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_household" CHECK (("auth"."account_emails"."kind" = 'household-inactive') = ("auth"."account_emails"."household_id" is not null));--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'account-inactive', 'household-inactive'));--> statement-breakpoint
-- The households nobody opened since a day, by id and nothing else, for the job that warns of deleting
-- them and does (ADR-0012 §5, ADR-0008 §9, clarifications): not a closed one, which is deleted by its
-- own rule, nor a paused one, whose inactivity stands still (ADR-0018 §8). It runs with its owner's
-- rights, which row-level security doesn't bind; each household is then read in its own transaction
-- as usual.
CREATE FUNCTION "unopened_households"("since" date) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT "id" FROM "households" WHERE "last_opened_on" <= "since" AND "closed_at" IS NULL
    AND NOT household_paused("id") $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "unopened_households"(date) FROM PUBLIC;
