CREATE TABLE "auth"."guardian_invitations" (
	"child_id" uuid PRIMARY KEY NOT NULL,
	"invited_by" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guardian_invitations_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."guardian_invitations" ADD CONSTRAINT "guardian_invitations_child_id_accounts_id_fk" FOREIGN KEY ("child_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."guardian_invitations" ADD CONSTRAINT "guardian_invitations_invited_by_accounts_id_fk" FOREIGN KEY ("invited_by") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guardian_invitations_invited_by" ON "auth"."guardian_invitations" USING btree ("invited_by");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left'));