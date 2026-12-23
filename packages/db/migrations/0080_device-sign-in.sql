CREATE TABLE "auth"."device_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"browser" text,
	"system" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"account_id" uuid,
	"approved_by_session" uuid,
	"used_at" timestamp with time zone,
	CONSTRAINT "device_requests_codeHash_unique" UNIQUE("code_hash"),
	CONSTRAINT "device_requests_approved" CHECK (("auth"."device_requests"."account_id" is null) = ("auth"."device_requests"."approved_by_session" is null)),
	CONSTRAINT "device_requests_used" CHECK ("auth"."device_requests"."used_at" is null or "auth"."device_requests"."account_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD COLUMN "kind" text DEFAULT 'sign-in' NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "auth"."sessions" ADD COLUMN "approved" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."device_requests" ADD CONSTRAINT "device_requests_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."device_requests" ADD CONSTRAINT "device_requests_approved_by_session_sessions_id_fk" FOREIGN KEY ("approved_by_session") REFERENCES "auth"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_requests_device" ON "auth"."device_requests" USING btree ("device_hash");--> statement-breakpoint
CREATE INDEX "device_requests_account" ON "auth"."device_requests" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "device_requests_session" ON "auth"."device_requests" USING btree ("approved_by_session");--> statement-breakpoint
CREATE INDEX "device_requests_expires_at" ON "auth"."device_requests" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_approved_by_accounts_id_fk" FOREIGN KEY ("approved_by") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_records_approved_by" ON "auth"."security_records" USING btree ("approved_by");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'data-export-ready', 'device-approved'));--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_kind" CHECK ("auth"."security_records"."kind" in ('sign-in', 'device-approval'));--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_approved_by" CHECK ("auth"."security_records"."kind" = 'device-approval' or "auth"."security_records"."approved_by" is null);