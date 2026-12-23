ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_week";--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" DROP CONSTRAINT "notification_preferences_channels";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "swap_id" uuid;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_household_id" UNIQUE("household_id","id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_swap" FOREIGN KEY ("household_id","swap_id") REFERENCES "public"."swaps"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_swap_id" CHECK (("notifications"."kind" in ('swap.proposed', 'swap.accepted', 'swap.declined')) = ("notifications"."swap_id" is not null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind" CHECK ("notifications"."kind" in ('plan.drafted', 'plan.published', 'swap.proposed', 'swap.accepted', 'swap.declined'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_week" CHECK (("notifications"."kind" in ('plan.drafted', 'plan.published', 'swap.proposed', 'swap.accepted', 'swap.declined')) = ("notifications"."week" is not null));--> statement-breakpoint
ALTER TABLE "auth"."notification_preferences" ADD CONSTRAINT "notification_preferences_channels" CHECK (jsonb_typeof("auth"."notification_preferences"."channels") = 'object'
        and "auth"."notification_preferences"."channels" - array['plan.published', 'swaps', 'plan.drafted'] = '{}'::jsonb
        and not jsonb_path_exists("auth"."notification_preferences"."channels", '$.* ? (!(@ == "push-and-email" || @ == "push" || @ == "email" || @ == "app"))'));