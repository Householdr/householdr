CREATE TABLE "auth"."suspensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"reason" text NOT NULL,
	"case_number" text NOT NULL,
	"suspended_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "suspensions_reason" CHECK ("auth"."suspensions"."reason" in ('taken-over', 'lost-access', 'misuse')),
	CONSTRAINT "suspensions_case_number" CHECK ("auth"."suspensions"."case_number" ~ '^[A-Za-z0-9-]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "auth"."suspensions" ADD CONSTRAINT "suspensions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "suspensions_open" ON "auth"."suspensions" USING btree ("account_id") WHERE "auth"."suspensions"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "suspensions_account" ON "auth"."suspensions" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected',
  'account.unlinked'));--> statement-breakpoint
-- Whether the operator suspended an account: its suspension hasn't ended (ADR-0018 §8, clarifications).
CREATE FUNCTION "account_suspended"("account" uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT FROM "auth"."suspensions"
    WHERE "suspensions"."account_id" = "account" AND "suspensions"."ended_at" IS NULL) $$;
--> statement-breakpoint
-- Whether a household is paused (ADR-0018 §8, clarifications): no adult in it has an account that isn't
-- suspended. A plain function, so row-level security binds whoever calls it.
CREATE FUNCTION "household_paused"("household" uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = public, pg_temp
  AS $$ SELECT NOT EXISTS (SELECT FROM "members"
    WHERE "members"."household_id" = "household" AND "members"."role" <> 'child'
      AND "members"."account_id" IS NOT NULL
      AND NOT account_suspended("members"."account_id")) $$;
--> statement-breakpoint
-- Nothing is planned for a paused household, nor are its members reminded.
CREATE OR REPLACE FUNCTION "started_households"() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT "id" FROM "households" WHERE "first_plan_week" IS NOT NULL AND "closed_at" IS NULL
    AND NOT household_paused("id") $$;
--> statement-breakpoint
-- Only the app's role calls them, granted by the migration step.
REVOKE ALL ON FUNCTION "account_suspended"(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "household_paused"(uuid) FROM PUBLIC;
