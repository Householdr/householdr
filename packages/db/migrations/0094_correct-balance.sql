ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_action";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_subject";--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_kind";--> statement-breakpoint
ALTER TABLE "ledger_entries" ALTER COLUMN "week" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "corrected_by" uuid;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_corrected_by" FOREIGN KEY ("household_id","corrected_by") REFERENCES "public"."members"("household_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action" CHECK ("activity_log"."action" in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected'));--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_subject" CHECK ("activity_log"."subject_id" is null or "activity_log"."action" in ('completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'profile.corrected',
  'account.unlinked', 'balance.corrected'));--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_correction" CHECK (("ledger_entries"."kind" = 'settlement') = ("ledger_entries"."week" is not null)
        and ("ledger_entries"."kind" = 'correction') = ("ledger_entries"."corrected_by" is not null)
        and ("ledger_entries"."kind" = 'correction') = ("ledger_entries"."reason" is not null));--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_reason" CHECK ("ledger_entries"."reason" in ('not-logged', 'logged-by-mistake', 'wrong-points', 'agreed',
        'earlier-correction'));--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_kind" CHECK ("ledger_entries"."kind" in ('settlement', 'correction'));