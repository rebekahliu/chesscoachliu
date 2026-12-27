CREATE TABLE "enrollment_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"student_id" integer NOT NULL,
	"kind" text NOT NULL,
	"class_id" integer,
	"replaces_class_id" integer,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "enrollment_overrides" ADD CONSTRAINT "enrollment_overrides_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_overrides" ADD CONSTRAINT "enrollment_overrides_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_overrides" ADD CONSTRAINT "enrollment_overrides_replaces_class_id_classes_id_fk" FOREIGN KEY ("replaces_class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrollment_overrides_student_id_idx" ON "enrollment_overrides" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "enrollment_overrides_dates_idx" ON "enrollment_overrides" USING btree ("start_date","end_date");--> statement-breakpoint
CREATE INDEX "enrollment_overrides_class_id_idx" ON "enrollment_overrides" USING btree ("class_id");--> statement-breakpoint
CREATE INDEX "enrollment_overrides_replaces_class_id_idx" ON "enrollment_overrides" USING btree ("replaces_class_id");