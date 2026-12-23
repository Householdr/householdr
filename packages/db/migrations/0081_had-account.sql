ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "had_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Of a former member without a link to an account, it isn't known any more: as if they had one.
UPDATE "members" SET "had_account" = true WHERE "account_id" IS NOT NULL OR "left_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted'));