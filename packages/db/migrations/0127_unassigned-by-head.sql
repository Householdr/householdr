ALTER TABLE "assignments" DROP CONSTRAINT "assignments_unassigned_cause";--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_unassigned_cause" CHECK ("assignments"."unassigned_cause" in ('nobody eligible', 'bound member not eligible',
        'linked member not eligible', 'unassigned by head'));