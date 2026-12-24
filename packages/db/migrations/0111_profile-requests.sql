ALTER TABLE "auth"."guardian_requests" DROP CONSTRAINT "guardian_requests_kind";--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" DROP CONSTRAINT "guardian_requests_birth_date";--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ALTER COLUMN "child_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD COLUMN "member_id" uuid;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD COLUMN "household_id" uuid;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_member" FOREIGN KEY ("household_id","member_id") REFERENCES "public"."members"("household_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_memberId_unique" UNIQUE("member_id");--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_about" CHECK (case when "auth"."guardian_requests"."kind" in ('account.delete', 'account.birth-date')
        then "auth"."guardian_requests"."child_id" is not null and "auth"."guardian_requests"."member_id" is null and "auth"."guardian_requests"."household_id" is null
        else "auth"."guardian_requests"."child_id" is null and "auth"."guardian_requests"."member_id" is not null and "auth"."guardian_requests"."household_id" is not null end);--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_name" CHECK (("auth"."guardian_requests"."kind" = 'profile.correct') = ("auth"."guardian_requests"."name" is not null));--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_kind" CHECK ("auth"."guardian_requests"."kind" in ('account.delete', 'account.birth-date', 'profile.delete', 'profile.correct'));--> statement-breakpoint
ALTER TABLE "auth"."guardian_requests" ADD CONSTRAINT "guardian_requests_birth_date" CHECK (("auth"."guardian_requests"."kind" in ('account.birth-date', 'profile.correct')) = ("auth"."guardian_requests"."birth_date" is not null));