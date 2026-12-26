ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_set_before_start";--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected',
        'deletion.started', 'deletion.confirmed', 'deletion.cancelled',
        'deletion.restored', 'approval.changed', 'pattern.changed', 'limits.changed'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected',
  'account.unlinked', 'balance.corrected', 'approval.changed',
  'pattern.changed', 'limits.changed'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_set_before_start" CHECK (("activity_log"."action" = 'household.started') = ("activity_log"."set_before_start" is not null)
        and case
          when "activity_log"."set_before_start" is null then true
          when jsonb_typeof("activity_log"."set_before_start") <> 'object' then false
          else "activity_log"."set_before_start" ?& array['shares', 'daysAway']
            and not jsonb_path_exists("activity_log"."set_before_start", '$.keyvalue() ? ((@.key != "shares" && @.key != "daysAway" && @.key != "profiles" && @.key != "limits")
  || @.value.type() != "array"
  || exists(@.value[*] ? (@.type() != "string"
    || !(@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"))))')
        end);