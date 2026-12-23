ALTER TABLE "members" DROP CONSTRAINT "members_name";--> statement-breakpoint
ALTER TABLE "parental_consents" ALTER COLUMN "member_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "child_name" text;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "child_birth_date" date;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "profile_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_name" CHECK ("members"."name" <> '' or ("members"."left_at" is not null and not "members"."shows_name"));--> statement-breakpoint
ALTER TABLE "parental_consents" ADD CONSTRAINT "parental_consents_child" CHECK (("parental_consents"."member_id" is not null and "parental_consents"."child_name" is null and "parental_consents"."child_birth_date" is null
          and "parental_consents"."profile_deleted_at" is null)
        or ("parental_consents"."member_id" is null and "parental_consents"."child_name" is not null and "parental_consents"."child_name" <> ''
          and "parental_consents"."profile_deleted_at" is not null));--> statement-breakpoint
-- A member's task constraints go when they leave or are removed (ADR-0001 §3, clarification). Those
-- of members who did before that was so still bound their tasks in every draft.
DELETE FROM "task_constraints" USING "members"
WHERE "members"."id" = "task_constraints"."member_id" AND "members"."left_at" IS NOT NULL;
