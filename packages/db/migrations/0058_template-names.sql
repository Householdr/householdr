ALTER TABLE "activity_log" DROP CONSTRAINT "activity_log_task_name";--> statement-breakpoint
ALTER TABLE "areas" DROP CONSTRAINT "areas_name";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_name";--> statement-breakpoint
ALTER TABLE "areas" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "activity_log" ADD COLUMN "task_template" text;--> statement-breakpoint
ALTER TABLE "areas" ADD COLUMN "template" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "template" text;--> statement-breakpoint
CREATE UNIQUE INDEX "areas_household_template" ON "areas" USING btree ("household_id","template");--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_task_name" CHECK (("activity_log"."action" in ('one-off.added', 'one-off.removed', 'assignment.given',
  'assignment.taken')) = ("activity_log"."task_name" is not null or "activity_log"."task_template" is not null)
        and ("activity_log"."task_name" is null or "activity_log"."task_template" is null));--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_name" CHECK (("areas"."name" is not null and "areas"."name" <> '' and char_length("areas"."name") <= 50)
        or ("areas"."name" is null and "areas"."template" is not null));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_name" CHECK (("tasks"."name" is not null and "tasks"."name" <> '') or ("tasks"."name" is null and "tasks"."template" is not null));