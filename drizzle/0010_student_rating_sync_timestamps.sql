ALTER TABLE "students" ADD COLUMN "uscf_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "chess_com_synced_at" timestamp with time zone;--> statement-breakpoint
UPDATE "students" s
SET "uscf_synced_at" = sub.max_recorded_at
FROM (
  SELECT "student_id", MAX("recorded_at") AS max_recorded_at
  FROM "ratings"
  WHERE "source" IN ('USCF', 'USCF Official')
  GROUP BY "student_id"
) sub
WHERE s."id" = sub."student_id" AND s."uscf_synced_at" IS NULL;--> statement-breakpoint
UPDATE "students" s
SET "chess_com_synced_at" = sub.max_recorded_at
FROM (
  SELECT "student_id", MAX("recorded_at") AS max_recorded_at
  FROM "ratings"
  WHERE "source" = 'chess.com'
  GROUP BY "student_id"
) sub
WHERE s."id" = sub."student_id" AND s."chess_com_synced_at" IS NULL;