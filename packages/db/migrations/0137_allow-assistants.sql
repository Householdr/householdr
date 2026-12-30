CREATE TABLE "auth"."connections" (
	"key_id" uuid PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text,
	"token_hash" text,
	"token_until" timestamp with time zone,
	"family_hash" text,
	"renewal_hash" text,
	"previous_hash" text,
	"renewed_at" timestamp with time zone,
	"answer" text,
	CONSTRAINT "connections_code_hash" UNIQUE("code_hash"),
	CONSTRAINT "connections_token_hash" UNIQUE("token_hash"),
	CONSTRAINT "connections_family_hash" UNIQUE("family_hash"),
	CONSTRAINT "connections_answer" CHECK ("auth"."connections"."answer" is null or ("auth"."connections"."previous_hash" is not null and "auth"."connections"."renewed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ALTER COLUMN "secret_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD COLUMN "assistant" text;--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD COLUMN "code_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth"."connections" ADD CONSTRAINT "connections_key_id_access_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "auth"."access_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD CONSTRAINT "access_keys_assistant" UNIQUE("account_id","assistant");--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD CONSTRAINT "access_keys_secret" CHECK (("auth"."access_keys"."assistant" is null) = ("auth"."access_keys"."secret_hash" is not null));--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD CONSTRAINT "access_keys_code" CHECK ("auth"."access_keys"."assistant" is not null or "auth"."access_keys"."code_until" is null);--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'access-key-made', 'assistant-connected', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead', 'took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left'));