CREATE TABLE "auth"."calendar_addresses" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"made_on" date NOT NULL,
	CONSTRAINT "calendar_addresses_token_hash" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "auth"."calendar_addresses" ADD CONSTRAINT "calendar_addresses_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth"."accounts"("id") ON DELETE cascade ON UPDATE no action;