CREATE TABLE "availability_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"series_id" text,
	"date" date NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "availability_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"day_of_week" integer NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	CONSTRAINT "availability_rules_day_start_end_unique" UNIQUE("day_of_week","start_time","end_time")
);
--> statement-breakpoint
CREATE TABLE "schedule_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"series_id" text,
	"kind" text NOT NULL,
	"class_id" integer,
	"class_schedule_id" integer,
	"student_id" integer,
	"title" text,
	"location" text,
	"original_date" date,
	"target_date" date,
	"target_start_time" text,
	"duration" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_class_schedule_id_class_schedules_id_fk" FOREIGN KEY ("class_schedule_id") REFERENCES "public"."class_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "availability_overrides_date_idx" ON "availability_overrides" USING btree ("date");--> statement-breakpoint
CREATE INDEX "availability_overrides_series_id_idx" ON "availability_overrides" USING btree ("series_id");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_overrides_slot_date_unique" ON "schedule_overrides" USING btree ("class_schedule_id","original_date") WHERE "schedule_overrides"."class_schedule_id" IS NOT NULL AND "schedule_overrides"."original_date" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "schedule_overrides_original_date_idx" ON "schedule_overrides" USING btree ("original_date");--> statement-breakpoint
CREATE INDEX "schedule_overrides_target_date_idx" ON "schedule_overrides" USING btree ("target_date");--> statement-breakpoint
CREATE INDEX "schedule_overrides_series_id_idx" ON "schedule_overrides" USING btree ("series_id");