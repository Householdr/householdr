CREATE TABLE "availability_patterns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"days" smallint[] NOT NULL,
	"start" date,
	"to_day" smallint,
	"from_time" time NOT NULL,
	"to_time" time NOT NULL,
	"first_day" date NOT NULL,
	"last_day" date,
	CONSTRAINT "availability_patterns_dates" CHECK ("availability_patterns"."last_day" >= "availability_patterns"."first_day"),
	CONSTRAINT "availability_patterns_shape" CHECK ("availability_patterns"."days" <@ '{1,2,3,4,5,6,7}'::smallint[] and ("availability_patterns"."to_day" is null or "availability_patterns"."to_day" between 1 and 7)
        and case "availability_patterns"."kind"
          when 'days' then cardinality("availability_patterns"."days") > 0 and "availability_patterns"."start" is null and "availability_patterns"."to_day" is null
          when 'week' then cardinality("availability_patterns"."days") = 1 and "availability_patterns"."start" is null and "availability_patterns"."to_day" is not null
          when 'fortnight' then cardinality("availability_patterns"."days") = 0 and "availability_patterns"."start" is not null
            and "availability_patterns"."to_day" is not null
          else false
        end)
);
--> statement-breakpoint
ALTER TABLE "availability_patterns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "availability_patterns" ADD CONSTRAINT "availability_patterns_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_patterns" ADD CONSTRAINT "availability_patterns_member" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "availability_patterns_household_member" ON "availability_patterns" USING btree ("household_id","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "availability_patterns_current" ON "availability_patterns" USING btree ("member_id") WHERE "availability_patterns"."last_day" is null;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected',
        'deletion.started', 'deletion.confirmed', 'deletion.cancelled', 'approval.changed',
        'pattern.changed'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected',
  'account.unlinked', 'balance.corrected', 'approval.changed',
  'pattern.changed'));--> statement-breakpoint
CREATE POLICY "household_only" ON "availability_patterns" AS PERMISSIVE FOR ALL TO public USING ("availability_patterns"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid) WITH CHECK ("availability_patterns"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid);