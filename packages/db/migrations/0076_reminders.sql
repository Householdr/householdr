ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" DROP CONSTRAINT "notification_preferences_channels";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "reminded" uuid[];--> statement-breakpoint
ALTER TABLE "occurrences" ADD COLUMN "settled_reminders" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "occurrences_window_end" ON "occurrences" USING btree ("household_id","window_end");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_reminded" CHECK (("notifications"."kind" = 'reminder.due') = ("notifications"."reminded" is not null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended', 'head.named', 'reminder.due'));--> statement-breakpoint
ALTER TABLE "occurrences" ADD CONSTRAINT "occurrences_settled_reminders" CHECK ("occurrences"."settled_reminders" <@ array['start', 'nudge']);--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" ADD CONSTRAINT "notification_preferences_channels" CHECK (jsonb_typeof("auth"."notification_preferences"."channels") = 'object'
        and "auth"."notification_preferences"."channels" - array['plan.published', 'reminders', 'plan.changed', 'swaps', 'plan.drafted', 'head'] = '{}'::jsonb
        and not jsonb_path_exists("auth"."notification_preferences"."channels", '$.* ? (!(@ == "push-and-email" || @ == "push" || @ == "email" || @ == "app"))'));