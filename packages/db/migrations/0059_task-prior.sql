ALTER TABLE "tasks" ADD COLUMN "prior" double precision DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_prior" CHECK ("tasks"."prior" > 0);