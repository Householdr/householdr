ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_id";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_in_app_only";--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded',
        'member.came-of-age'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'member.came-of-age', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected',
  'account.unlinked'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended', 'head.named', 'head.proposed', 'guardianship.ended', 'member.came-of-age', 'reminder.due'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_id" CHECK ("notifications"."kind" in ('membership.ended', 'guardianship.ended', 'member.came-of-age') or "notifications"."subject_id" is null);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_in_app_only" CHECK ("notifications"."kind" not in ('membership.ended', 'guardianship.ended', 'member.came-of-age') or ("notifications"."push_after" is null and "notifications"."email_after" is null and "notifications"."same_day_after" is null));