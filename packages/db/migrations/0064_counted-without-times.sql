ALTER TABLE "notifications" ADD COLUMN "push_counted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "email_counted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "push_counted_at";--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "email_counted_at";