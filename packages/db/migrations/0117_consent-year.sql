-- The households with a consent record for a child's account, by id and nothing else (ADR-0008 §9,
-- clarifications), found as that account is deleted: the record's year starts then, if the child's
-- profile is gone already (ADR-0012 §5, clarification). The household itself may be gone too.
CREATE FUNCTION "child_consent_households"("account" uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT DISTINCT "household_id" FROM "parental_consents"
      WHERE "child_account_id" = "account" $$;
--> statement-breakpoint
-- Only the app's role calls it, granted by the migration step.
REVOKE ALL ON FUNCTION "child_consent_households"(uuid) FROM PUBLIC;
