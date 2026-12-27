ALTER TABLE "students" ADD COLUMN "uscf_official_synced_cycle" date;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "uscf_standings_synced_report_date" date;--> statement-breakpoint
UPDATE "students" s
SET "uscf_official_synced_cycle" = sub.max_supplement_date
FROM (
  SELECT "student_id", MAX("supplement_date") AS max_supplement_date
  FROM "ratings"
  WHERE "source" = 'USCF Official' AND "supplement_date" IS NOT NULL
  GROUP BY "student_id"
) sub
WHERE s."id" = sub."student_id" AND s."uscf_official_synced_cycle" IS NULL;--> statement-breakpoint
UPDATE "students" s
SET "uscf_standings_synced_report_date" = sub.max_standing_month
FROM (
  SELECT "student_id", DATE_TRUNC('month', MAX("datetime") AT TIME ZONE 'UTC')::date AS max_standing_month
  FROM "standings"
  GROUP BY "student_id"
) sub
WHERE s."id" = sub."student_id" AND s."uscf_standings_synced_report_date" IS NULL;