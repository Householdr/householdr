ALTER TABLE "notifications" ADD COLUMN "given" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "push_counted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "email_counted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "counted";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_given" CHECK ("notifications"."given" is null or (jsonb_typeof("notifications"."given") = 'object' and "notifications"."kind" in ('plan.published', 'plan.changed', 'swap.accepted')));