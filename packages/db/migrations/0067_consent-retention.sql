-- The households with a consent record of a deleted profile, by id and nothing else, for the job
-- that deletes those records after their year (ADR-0012 §5, ADR-0008 §9, clarifications). It runs
-- with its owner's rights, which row-level security doesn't bind; each household is then read in
-- its own transaction as usual.
CREATE FUNCTION "deleted_profile_households"() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT DISTINCT "household_id" FROM "parental_consents"
      WHERE "profile_deleted_at" IS NOT NULL $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "deleted_profile_households"() FROM PUBLIC;
