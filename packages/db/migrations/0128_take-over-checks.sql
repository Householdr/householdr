CREATE TABLE "auth"."take_over_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"decision" text NOT NULL,
	"case_number" text NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "take_over_checks_decision" CHECK ("auth"."take_over_checks"."decision" in ('yes', 'no')),
	CONSTRAINT "take_over_checks_case_number" CHECK ("auth"."take_over_checks"."case_number" ~ '^[A-Za-z0-9-]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_recipient";--> statement-breakpoint
ALTER TABLE "auth"."account_pushes" DROP CONSTRAINT "account_pushes_kind";--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD COLUMN "reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD COLUMN "told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD COLUMN "operator_told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."take_over_checks" ADD CONSTRAINT "take_over_checks_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "take_over_checks_account" ON "auth"."take_over_checks" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead', 'took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left'));--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_recipient" CHECK (("auth"."account_emails"."kind" = 'sign-up' and "auth"."account_emails"."account_id" is null and "auth"."account_emails"."email" is not null)
        or ("auth"."account_emails"."kind" in ('email-change', 'email-changed', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead') and "auth"."account_emails"."account_id" is not null and "auth"."account_emails"."email" is not null)
        or ("auth"."account_emails"."kind" not in ('sign-up', 'email-change', 'email-changed', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead') and "auth"."account_emails"."account_id" is not null and "auth"."account_emails"."email" is null));--> statement-breakpoint
ALTER TABLE "auth"."account_pushes" ADD CONSTRAINT "account_pushes_kind" CHECK ("auth"."account_pushes"."kind" in ('child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead'));--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD CONSTRAINT "take_overs_reported" CHECK ("auth"."take_overs"."reported_at" is not null or ("auth"."take_overs"."told_at" is null and "auth"."take_overs"."operator_told_at" is null and "auth"."take_overs"."approved_at" is null));