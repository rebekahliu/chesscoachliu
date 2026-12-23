ALTER TABLE "ratings" ADD COLUMN "supplement_date" date;--> statement-breakpoint
ALTER TABLE "ratings" ADD COLUMN "is_provisional" boolean;--> statement-breakpoint
ALTER TABLE "ratings" ADD COLUMN "provisional_games" integer;