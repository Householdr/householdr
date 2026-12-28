CREATE TABLE "auth"."account_pushes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"account_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"push_after" timestamp with time zone,
	CONSTRAINT "account_pushes_kind" CHECK ("auth"."account_pushes"."kind" in ('child-removed', 'child-took-over'))
);
--> statement-breakpoint
ALTER TABLE "auth"."account_pushes" ADD CONSTRAINT "account_pushes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_pushes_account" ON "auth"."account_pushes" USING btree ("account_id");