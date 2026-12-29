CREATE TABLE "auth"."access_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"name" text NOT NULL,
	"may_mark" boolean NOT NULL,
	"made_on" date NOT NULL,
	CONSTRAINT "access_keys_secret_hash" UNIQUE("secret_hash")
);
--> statement-breakpoint
CREATE TABLE "auth"."access_keys_seen" (
	"key_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	CONSTRAINT "access_keys_seen_key_id_session_id_pk" PRIMARY KEY("key_id","session_id")
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."access_keys" ADD CONSTRAINT "access_keys_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."access_keys_seen" ADD CONSTRAINT "access_keys_seen_key_id_access_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "auth"."access_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."access_keys_seen" ADD CONSTRAINT "access_keys_seen_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "auth"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_keys_account" ON "auth"."access_keys" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "access_keys_seen_session" ON "auth"."access_keys_seen" USING btree ("session_id");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'access-key-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead', 'took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left'));