ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_week";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_swap_id";--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" DROP CONSTRAINT "notification_preferences_channels";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "changed" uuid[];--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_changed" CHECK (("notifications"."kind" = 'plan.changed') = ("notifications"."changed" is not null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_week" CHECK (("notifications"."kind" in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed')) = ("notifications"."week" is not null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_swap_id" CHECK (("notifications"."kind" in ('swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed')) = ("notifications"."swap_id" is not null));--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" ADD CONSTRAINT "notification_preferences_channels" CHECK (jsonb_typeof("auth"."notification_preferences"."channels") = 'object'
        and "auth"."notification_preferences"."channels" - array['plan.published', 'plan.changed', 'swaps', 'plan.drafted'] = '{}'::jsonb
        and not jsonb_path_exists("auth"."notification_preferences"."channels", '$.* ? (!(@ == "push-and-email" || @ == "push" || @ == "email" || @ == "app"))'));