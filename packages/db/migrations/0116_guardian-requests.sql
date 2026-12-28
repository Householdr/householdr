CREATE TABLE "auth"."guardian_answers" (
	"request_id" uuid NOT NULL,
	"guardian_id" uuid NOT NULL,
	CONSTRAINT "guardian_answers_request_id_guardian_id_pk" PRIMARY KEY("request_id","guardian_id")
);
--> statement-breakpoint
CREATE TABLE "auth"."guardian_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"child_id" uuid NOT NULL,
	"asked_by" uuid NOT NULL,
	"kind" text NOT NULL,
	"birth_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guardian_requests_childId_unique" UNIQUE("child_id"),
	CONSTRAINT "guardian_requests_kind" CHECK ("auth"."guardian_requests"."kind" in ('account.delete', 'account.birth-date')),
	CONSTRAINT "guardian_requests_birth_date" CHECK (("auth"."guardian_requests"."kind" = 'account.birth-date') = ("auth"."guardian_requests"."birth_date" is not null))
);
--> statement-breakpoint
ALTER TABLE "auth"."account_emails" DROP CONSTRAINT "account_emails_kind";--> statement-breakpoint
ALTER TABLE "auth"."guardian_answers" ADD CONSTRAINT "guardian_answers_request_id_guardian_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "auth"."guardian_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."guardian_answers" ADD CONSTRAINT "guardian_answers_guardian_id_accounts_id_fk" FOREIGN KEY ("guardian_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_child_id_accounts_id_fk" FOREIGN KEY ("child_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_asked_by_accounts_id_fk" FOREIGN KEY ("asked_by") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guardian_answers_guardian" ON "auth"."guardian_answers" USING btree ("guardian_id");--> statement-breakpoint
CREATE INDEX "guardian_requests_asked_by" ON "auth"."guardian_requests" USING btree ("asked_by");--> statement-breakpoint
ALTER TABLE "auth"."account_emails" ADD CONSTRAINT "account_emails_kind" CHECK ("auth"."account_emails"."kind" in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-inactive', 'guardians-asked'));