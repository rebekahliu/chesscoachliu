ALTER TABLE "sessions" ADD COLUMN "class_name" text;--> statement-breakpoint
UPDATE "sessions" AS s
SET
  "class_name" = COALESCE(s."class_name", c."name"),
  "title" = COALESCE(
    s."title",
    (SELECT o."title" FROM "schedule_overrides" AS o WHERE o."id" = s."schedule_override_id"),
    c."name"
  ),
  "duration" = COALESCE(
    s."duration",
    (SELECT o."duration" FROM "schedule_overrides" AS o WHERE o."id" = s."schedule_override_id"),
    c."duration"
  )
FROM "classes" AS c
WHERE s."class_id" = c."id"
  AND (s."class_name" IS NULL OR s."title" IS NULL OR s."duration" IS NULL);--> statement-breakpoint
UPDATE "sessions" AS s
SET
  "title" = COALESCE(s."title", o."title"),
  "duration" = COALESCE(s."duration", o."duration")
FROM "schedule_overrides" AS o
WHERE s."schedule_override_id" = o."id"
  AND (s."title" IS NULL OR s."duration" IS NULL);