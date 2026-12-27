CREATE TABLE "incoming_payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"email_message_id" text NOT NULL,
	"transaction_ref" text,
	"parsed_source" text,
	"parse_status" text DEFAULT 'parsed' NOT NULL,
	"amount" numeric(10, 2),
	"payment_datetime" timestamp with time zone,
	"payer_name" text,
	"payer_email" text,
	"memo" text,
	"suggested_student_id" integer,
	"match_reason" text,
	"raw_subject" text,
	"raw_from" text,
	"raw_to" text,
	"raw_text" text,
	"email_received_at" timestamp with time zone NOT NULL,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "student_payers" (
	"id" serial PRIMARY KEY NOT NULL,
	"student_id" integer NOT NULL,
	"source" text,
	"payer_name_normalized" text,
	"payer_email_normalized" text,
	"display_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "incoming_payment_id" integer;--> statement-breakpoint
ALTER TABLE "incoming_payments" ADD CONSTRAINT "incoming_payments_suggested_student_id_students_id_fk" FOREIGN KEY ("suggested_student_id") REFERENCES "public"."students"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_payers" ADD CONSTRAINT "student_payers_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "incoming_payments_email_message_id_unique" ON "incoming_payments" USING btree ("email_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incoming_payments_source_tx_ref_unique" ON "incoming_payments" USING btree ("parsed_source","transaction_ref") WHERE "incoming_payments"."parsed_source" IS NOT NULL AND "incoming_payments"."transaction_ref" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "incoming_payments_status_created_idx" ON "incoming_payments" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "student_payers_student_id_idx" ON "student_payers" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "student_payers_email_norm_idx" ON "student_payers" USING btree ("payer_email_normalized");--> statement-breakpoint
CREATE INDEX "student_payers_name_norm_idx" ON "student_payers" USING btree ("payer_name_normalized");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_incoming_payment_id_incoming_payments_id_fk" FOREIGN KEY ("incoming_payment_id") REFERENCES "public"."incoming_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_incoming_payment_id_idx" ON "payments" USING btree ("incoming_payment_id");