-- Before this index, two resets at once could add a second password row (ADR-0010 §2), and sign-in
-- used either. Keep one per account: one the library reads (its account ID is the user's), with a
-- password, the one changed last.
DELETE FROM "auth"."credentials" WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id", row_number() OVER (
      PARTITION BY "user_id"
      ORDER BY "account_id" = "user_id"::text DESC, "password" IS NULL, "updated_at" DESC, "id" DESC
    ) AS "n"
    FROM "auth"."credentials" WHERE "provider_id" = 'credential'
  ) AS "ranked" WHERE "n" > 1
);--> statement-breakpoint
CREATE UNIQUE INDEX "credentials_one_password" ON "auth"."credentials" USING btree ("user_id") WHERE "auth"."credentials"."provider_id" = 'credential';
