CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"completion_id" uuid NOT NULL,
	"answer" text NOT NULL,
	"estimate" double precision NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "feedback_once" UNIQUE("completion_id","member_id"),
	CONSTRAINT "feedback_answer" CHECK ("feedback"."answer" in ('easier', 'about right', 'harder'))
);
--> statement-breakpoint
ALTER TABLE "feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_member" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_completion" FOREIGN KEY ("household_id","completion_id") REFERENCES "public"."completions"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_household_member" ON "feedback" USING btree ("household_id","member_id");--> statement-breakpoint
CREATE POLICY "household_only" ON "feedback" AS PERMISSIVE FOR ALL TO public USING ("feedback"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid) WITH CHECK ("feedback"."household_id" = nullif(current_setting('householdr.household_id', true), '')::uuid);