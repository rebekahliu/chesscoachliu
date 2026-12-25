ALTER TABLE "sessions" ADD COLUMN "class_schedule_id" integer;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "schedule_override_id" integer;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_class_schedule_id_class_schedules_id_fk" FOREIGN KEY ("class_schedule_id") REFERENCES "public"."class_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_schedule_override_id_schedule_overrides_id_fk" FOREIGN KEY ("schedule_override_id") REFERENCES "public"."schedule_overrides"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_schedule_override_id_unique" ON "sessions" USING btree ("schedule_override_id") WHERE "sessions"."schedule_override_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sessions_datetime_idx" ON "sessions" USING btree ("datetime");--> statement-breakpoint
CREATE INDEX "sessions_class_schedule_id_idx" ON "sessions" USING btree ("class_schedule_id");