CREATE TABLE "auth"."take_overs" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"terms_version" text,
	"terms_accepted_at" timestamp with time zone,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "take_overs_terms" CHECK (("auth"."take_overs"."terms_version" is null) = ("auth"."take_overs"."terms_accepted_at" is null))
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_child";--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_recipient";--> statement-breakpoint
ALTER TABLE "auth"."account_pushes" DROP CONSTRAINT "account_pushes_kind";--> statement-breakpoint
ALTER TABLE "auth"."verifications" DROP CONSTRAINT "verifications_purpose";--> statement-breakpoint
ALTER TABLE "auth"."take_overs" ADD CONSTRAINT "take_overs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_child" CHECK (("auth"."account_emails"."kind" in ('child-inactive', 'child-takes-over')) = ("auth"."account_emails"."child_id" is not null));--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'take-over-started', 'take-over-ended', 'took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left'));--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_recipient" CHECK (("auth"."account_emails"."kind" = 'sign-up' and "auth"."account_emails"."account_id" is null and "auth"."account_emails"."email" is not null)
        or ("auth"."account_emails"."kind" in ('email-change', 'email-changed', 'take-over-started', 'take-over-ended') and "auth"."account_emails"."account_id" is not null and "auth"."account_emails"."email" is not null)
        or ("auth"."account_emails"."kind" not in ('sign-up', 'email-change', 'email-changed', 'take-over-started', 'take-over-ended') and "auth"."account_emails"."account_id" is not null and "auth"."account_emails"."email" is null));--> statement-breakpoint
ALTER TABLE "auth"."account_pushes" ADD CONSTRAINT "account_pushes_kind" CHECK ("auth"."account_pushes"."kind" in ('child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'take-over-started', 'take-over-ended'));--> statement-breakpoint
ALTER TABLE "auth"."verifications" ADD CONSTRAINT "verifications_purpose" CHECK ("auth"."verifications"."purpose" in ('password-reset', 'sign-up', 'email-change', 'take-over-stop'));