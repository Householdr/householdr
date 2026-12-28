CREATE TABLE "auth"."account_guardians" (
	"child_id" uuid NOT NULL,
	"guardian_id" uuid NOT NULL,
	CONSTRAINT "account_guardians_child_id_guardian_id_pk" PRIMARY KEY("child_id","guardian_id"),
	CONSTRAINT "account_guardians_other" CHECK ("auth"."account_guardians"."child_id" <> "auth"."account_guardians"."guardian_id")
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."security_records" ALTER COLUMN "ip_address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "child_account_id" uuid;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD COLUMN "birth_date" date;--> statement-breakpoint
ALTER TABLE "auth"."device_requests" ADD COLUMN "for_child" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "auth"."account_guardians" ADD CONSTRAINT "account_guardians_child_id_accounts_id_fk" FOREIGN KEY ("child_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."account_guardians" ADD CONSTRAINT "account_guardians_guardian_id_accounts_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_guardians_guardian" ON "auth"."account_guardians" USING btree ("guardian_id");--> statement-breakpoint
ALTER TABLE "parental_consents" ADD CONSTRAINT "parental_consents_child_account_id_accounts_id_fk" FOREIGN KEY ("child_account_id") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_approved_by_accounts_id_fk" FOREIGN KEY ("approved_by") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "parental_consents_child_account" ON "parental_consents" USING btree ("child_account_id");--> statement-breakpoint
CREATE INDEX "security_records_approved_by" ON "auth"."security_records" USING btree ("approved_by");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over'));--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD CONSTRAINT "accounts_managed" CHECK (not "auth"."accounts"."managed" or ("auth"."accounts"."birth_date" is not null and "auth"."accounts"."email" like '%.invalid'
        and not "auth"."accounts"."email_verified" and not "auth"."accounts"."two_factor_enabled"));--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_approved_by" CHECK ("auth"."security_records"."approved_by" is null or "auth"."security_records"."kind" = 'device-approval');--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_ip_address" CHECK ("auth"."security_records"."ip_address" is not null or "auth"."security_records"."kind" = 'device-approval');