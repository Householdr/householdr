ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "helps_improve" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "left_out_of_figures" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "households" ADD COLUMN "figures_from" date;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.planTimes', 'household.rebalance',
        'household.weekStart', 'household.helpImprove', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'swap.withdrawn', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected',
        'deletion.started', 'deletion.confirmed', 'deletion.cancelled',
        'deletion.restored', 'approval.changed', 'pattern.changed', 'limits.changed'));