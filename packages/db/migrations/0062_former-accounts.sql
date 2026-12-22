ALTER TABLE "members" ADD COLUMN "former_account_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_former_account_id_accounts_id_fk" FOREIGN KEY ("former_account_id") REFERENCES "auth"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "members_former_account" ON "members" USING btree ("former_account_id");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_former_account" CHECK ("members"."former_account_id" is null or "members"."left_at" is not null);--> statement-breakpoint
-- The households that hold something of an account's for its export, by id and nothing else (ADR-0012
-- §6, ADR-0008 §9, clarifications): those it is in or has left, closed ones too, so the file never
-- depends on their heads, and those with a child's profile it guards or consented for.
CREATE FUNCTION "account_data_households"("account" uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT "household_id" FROM "members"
      WHERE "account_id" = "account" OR "former_account_id" = "account"
    UNION SELECT "household_id" FROM "profile_guardians" WHERE "account_id" = "account"
    UNION SELECT "household_id" FROM "parental_consents" WHERE "given_by" = "account" $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "account_data_households"(uuid) FROM PUBLIC;
