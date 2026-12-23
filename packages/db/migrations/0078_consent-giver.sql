ALTER TABLE "parental_consents" ALTER COLUMN "given_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "giver_name" text;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD COLUMN "giver_email" text;--> statement-breakpoint
ALTER TABLE "parental_consents" ADD CONSTRAINT "parental_consents_giver" CHECK (("parental_consents"."given_by" is not null and "parental_consents"."giver_name" is null and "parental_consents"."giver_email" is null)
        or ("parental_consents"."given_by" is null and "parental_consents"."giver_name" is not null and "parental_consents"."giver_name" <> ''
          and "parental_consents"."giver_email" is not null and "parental_consents"."giver_email" <> ''));