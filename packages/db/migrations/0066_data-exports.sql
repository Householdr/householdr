CREATE TABLE "auth"."data_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"file" text,
	"downloaded" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "data_exports_accountId_unique" UNIQUE("account_id"),
	CONSTRAINT "data_exports_downloaded" CHECK (not "auth"."data_exports"."downloaded" or "auth"."data_exports"."file" is not null)
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."data_exports" ADD CONSTRAINT "data_exports_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_exports_expires" ON "auth"."data_exports" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'data-export-ready'));