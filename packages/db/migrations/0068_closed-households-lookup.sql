-- The closed households, by id and nothing else, for the job that deletes them after 14 days
-- (ADR-0018 §2, ADR-0012 §6, ADR-0008 §9, clarifications). It runs with its owner's rights, which
-- row-level security doesn't bind; each household is then read in its own transaction as usual.
CREATE FUNCTION "closed_households"() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT "id" FROM "households" WHERE "closed_at" IS NOT NULL $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "closed_households"() FROM PUBLIC;
