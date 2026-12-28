CREATE TABLE "grade_rollovers" (
	"id" serial PRIMARY KEY NOT NULL,
	"rollover_year" integer NOT NULL,
	"execution_id" text,
	"updated_count" integer DEFAULT 0 NOT NULL,
	"unchanged_count" integer DEFAULT 0 NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "grade_rollovers_year_unique" ON "grade_rollovers" USING btree ("rollover_year");--> statement-breakpoint
CREATE UNIQUE INDEX "grade_rollovers_execution_id_unique" ON "grade_rollovers" USING btree ("execution_id") WHERE "grade_rollovers"."execution_id" IS NOT NULL;