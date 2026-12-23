CREATE TABLE "head_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"proposed_by" uuid NOT NULL,
	"steps_down" boolean NOT NULL,
	CONSTRAINT "head_proposals_one_each" UNIQUE("household_id","member_id"),
	CONSTRAINT "head_proposals_members" CHECK ("head_proposals"."member_id" <> "head_proposals"."proposed_by")
);
--> statement-breakpoint
ALTER TABLE "head_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "head_proposals" ADD CONSTRAINT "head_proposals_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "head_proposals" ADD CONSTRAINT "head_proposals_member" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "head_proposals" ADD CONSTRAINT "head_proposals_proposed_by" FOREIGN KEY ("household_id","proposed_by") REFERENCES "public"."members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "head_proposals_steps_down" ON "head_proposals" USING btree ("household_id","proposed_by") WHERE "head_proposals"."steps_down";--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended', 'head.named', 'head.proposed', 'reminder.due'));--> statement-breakpoint
CREATE POLICY "household_only" ON "head_proposals" AS PERMISSIVE FOR ALL TO public USING ("head_proposals"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid) WITH CHECK ("head_proposals"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid);