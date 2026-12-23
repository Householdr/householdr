CREATE TABLE "auth"."security_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"signed_in_at" timestamp with time zone NOT NULL,
	"ip_address" text NOT NULL,
	"browser" text,
	"system" text
);
--> statement-breakpoint
ALTER TABLE "auth"."security_records" ADD CONSTRAINT "security_records_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_records_account" ON "auth"."security_records" USING btree ("account_id","signed_in_at");--> statement-breakpoint
CREATE INDEX "security_records_signed_in_at" ON "auth"."security_records" USING btree ("signed_in_at");