ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "deletion_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "deletion_stood_still" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected',
        'deletion.started', 'deletion.confirmed', 'deletion.cancelled',
        'deletion.restored', 'approval.changed', 'pattern.changed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended', 'head.named', 'head.proposed', 'guardianship.ended', 'member.came-of-age', 'deletion.started', 'deletion.restored', 'reminder.due'));