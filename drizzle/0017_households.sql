CREATE TABLE "households" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_names" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "household_payers" (
	"id" serial PRIMARY KEY NOT NULL,
	"household_id" integer NOT NULL,
	"source" text,
	"payer_name_normalized" text,
	"payer_email_normalized" text,
	"display_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "household_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "household_id" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payer_name" text;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD COLUMN "suggested_household_id" integer;--> statement-breakpoint
DO $$
DECLARE
  rec RECORD;
  v_household_id integer;
BEGIN
  FOR rec IN
    SELECT DISTINCT s.id AS student_id, s.name AS student_name
    FROM "students" s
    WHERE EXISTS (SELECT 1 FROM "payments" p WHERE p."student_id" = s.id)
       OR EXISTS (SELECT 1 FROM "student_payers" sp WHERE sp."student_id" = s.id)
       OR EXISTS (SELECT 1 FROM "incoming_payments" ip WHERE ip."suggested_student_id" = s.id)
    ORDER BY s.id
  LOOP
    INSERT INTO "households" ("parent_names")
    VALUES (ARRAY[rec.student_name || ' (Parent)'])
    RETURNING "id" INTO v_household_id;

    UPDATE "students"
    SET "household_id" = v_household_id
    WHERE "id" = rec.student_id;

    UPDATE "payments"
    SET "household_id" = v_household_id
    WHERE "student_id" = rec.student_id;

    UPDATE "incoming_payments"
    SET "suggested_household_id" = v_household_id
    WHERE "suggested_student_id" = rec.student_id;

    INSERT INTO "household_payers" (
      "household_id",
      "source",
      "payer_name_normalized",
      "payer_email_normalized",
      "display_label",
      "created_at"
    )
    SELECT
      v_household_id,
      sp."source",
      sp."payer_name_normalized",
      sp."payer_email_normalized",
      sp."display_label",
      sp."created_at"
    FROM "student_payers" sp
    WHERE sp."student_id" = rec.student_id;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "household_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "household_payers" ADD CONSTRAINT "household_payers_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_suggested_household_id_households_id_fk" FOREIGN KEY ("suggested_household_id") REFERENCES "public"."households"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "students_household_id_idx" ON "students" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "household_payers_household_id_idx" ON "household_payers" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "household_payers_email_norm_idx" ON "household_payers" USING btree ("payer_email_normalized");--> statement-breakpoint
CREATE INDEX "household_payers_name_norm_idx" ON "household_payers" USING btree ("payer_name_normalized");--> statement-breakpoint
CREATE INDEX "payments_household_id_idx" ON "payments" USING btree ("household_id");--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_student_id_students_id_fk";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN "student_id";--> statement-breakpoint
ALTER TABLE "incoming_payments" DROP CONSTRAINT "incoming_payments_suggested_student_id_students_id_fk";--> statement-breakpoint
ALTER TABLE "incoming_payments" DROP COLUMN "suggested_student_id";--> statement-breakpoint
DROP TABLE "student_payers";
