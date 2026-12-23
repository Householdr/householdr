ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_id_members_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_id" CHECK ("notifications"."kind" = 'membership.ended' or "notifications"."subject_id" is null);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_in_app_only" CHECK ("notifications"."kind" <> 'membership.ended' or ("notifications"."push_after" is null and "notifications"."email_after" is null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended'));--> statement-breakpoint
-- The households not closed, in setup or past it, by id and nothing else, for the worker's jobs
-- that serve households still in setup too, which a notice about the membership can reach before
-- the first plan, such as deleting notifications after 90 days (ADR-0014 §7, ADR-0008 §9 and §10,
-- clarifications). It runs with its owner's rights, which row-level security doesn't bind; each
-- household is then read in its own transaction as usual.
CREATE FUNCTION "open_households"() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT "id" FROM "households" WHERE "closed_at" IS NULL $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "open_households"() FROM PUBLIC;
