ALTER TABLE "auth"."accounts" ADD COLUMN "recovered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD COLUMN "waits_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD CONSTRAINT "accounts_recovery" CHECK (("auth"."accounts"."recovered_at" is null) = ("auth"."accounts"."waits_until" is null));