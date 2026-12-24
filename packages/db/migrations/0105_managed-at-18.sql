ALTER TABLE "auth"."accounts" DROP CONSTRAINT "accounts_managed";--> statement-breakpoint
ALTER TABLE "auth"."accounts" ADD CONSTRAINT "accounts_managed" CHECK (not "auth"."accounts"."managed" or ("auth"."accounts"."email" like '%.invalid'
        and not "auth"."accounts"."email_verified" and not "auth"."accounts"."two_factor_enabled"));--> statement-breakpoint
-- Nor does an account that has no address of its own run a household: one still managed as its child
-- turned 18 (ADR-0010 §7, clarification).
CREATE OR REPLACE FUNCTION "household_paused"("household" uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = public, pg_temp
  AS $$ SELECT NOT EXISTS (SELECT FROM "members"
    JOIN "auth"."accounts" ON "accounts"."id" = "members"."account_id" AND NOT "accounts"."managed"
    WHERE "members"."household_id" = "household" AND "members"."role" <> 'child'
      AND NOT account_suspended("members"."account_id")) $$;
