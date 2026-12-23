import { config } from "dotenv";
import { count } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

config({ path: [".env.local", ".env"], quiet: true });

interface ScheduleSlotSeed {
  dayOfWeek: number;
  startTime: string;
}

interface ClassScheduleSeed {
  name: string;
  type: "endgame" | "middlegame" | "general";
  location: "online" | "in person";
  capacity: number;
  duration: number;
  schedules: ScheduleSlotSeed[];
}

interface AvailabilityRuleSeed {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

const PERMANENT_CLASSES: ClassScheduleSeed[] = [
  // Endgame (5 classes, 6 slots)
  { name: "E1", type: "endgame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "21:00" }] },
  { name: "E2", type: "endgame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "19:30" }] },
  {
    name: "E4",
    type: "endgame",
    location: "online",
    capacity: 8,
    duration: 60,
    schedules: [
      { dayOfWeek: 1, startTime: "16:00" },
      { dayOfWeek: 5, startTime: "18:00" },
    ],
  },
  { name: "E5", type: "endgame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "16:00" }] },
  { name: "E6", type: "endgame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 4, startTime: "18:00" }] },

  // Middlegame (5 classes, 6 slots)
  { name: "M1", type: "middlegame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 2, startTime: "16:00" }] },
  { name: "M2", type: "middlegame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 2, startTime: "18:00" }] },
  { name: "M3", type: "middlegame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 2, startTime: "20:30" }] },
  {
    name: "M4",
    type: "middlegame",
    location: "online",
    capacity: 8,
    duration: 60,
    schedules: [
      { dayOfWeek: 4, startTime: "16:00" },
      { dayOfWeek: 5, startTime: "17:00" },
    ],
  },
  { name: "M6", type: "middlegame", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 4, startTime: "15:00" }] },

  // General (30 classes, 31 slots)
  { name: "G3", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "21:00" }] },
  { name: "G4", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 1, startTime: "17:00" }] },
  { name: "G5", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "20:00" }] },
  { name: "G6", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 1, startTime: "18:00" }] },
  { name: "G7", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 5, startTime: "12:30" }] },
  { name: "G8", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 2, startTime: "17:00" }] },
  { name: "G9", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 5, startTime: "15:30" }] },
  { name: "G10", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 2, startTime: "19:30" }] },
  {
    name: "G11",
    type: "general",
    location: "online",
    capacity: 8,
    duration: 60,
    schedules: [
      { dayOfWeek: 4, startTime: "09:00" },
      { dayOfWeek: 5, startTime: "09:00" },
    ],
  },
  { name: "G12", type: "general", location: "online", capacity: 8, duration: 30, schedules: [{ dayOfWeek: 3, startTime: "20:30" }] },
  { name: "G13", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 0, startTime: "19:30" }] },
  { name: "G15", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 1, startTime: "19:30" }] },
  { name: "G16", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 1, startTime: "20:30" }] },
  { name: "G17", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "17:00" }] },
  { name: "G18", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 0, startTime: "14:00" }] },
  { name: "G20", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 4, startTime: "19:30" }] },
  { name: "G21", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "14:30" }] },
  { name: "G22", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "14:50" }] },
  { name: "G23", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 3, startTime: "18:00" }] },
  { name: "G24", type: "general", location: "online", capacity: 8, duration: 30, schedules: [{ dayOfWeek: 0, startTime: "16:00" }] },
  { name: "G25", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "19:00" }] },
  { name: "G26", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 0, startTime: "17:30" }] },
  { name: "G27", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "13:30" }] },
  { name: "G28", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "09:00" }] },
  { name: "G29", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "15:30" }] },
  { name: "G30", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 0, startTime: "16:30" }] },
  { name: "G31", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "10:30" }] },
  { name: "G32", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 4, startTime: "17:00" }] },
  { name: "G33", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 6, startTime: "11:30" }] },
  { name: "G34", type: "general", location: "online", capacity: 8, duration: 60, schedules: [{ dayOfWeek: 0, startTime: "15:00" }] },
];

// Sunday–Saturday default recurring weekly coaching availability (America/Los_Angeles)
const DEFAULT_AVAILABILITY_RULES: AvailabilityRuleSeed[] = [
  // Sunday: 2:00–6:30 PM, 7:30–10:30 PM
  { dayOfWeek: 0, startTime: "14:00", endTime: "18:30" },
  { dayOfWeek: 0, startTime: "19:30", endTime: "22:30" },
  // Monday: 9:00 AM–7:00 PM, 7:30–10:30 PM (7:00–7:30 PM dinner break)
  { dayOfWeek: 1, startTime: "09:00", endTime: "19:00" },
  { dayOfWeek: 1, startTime: "19:30", endTime: "22:30" },
  // Tuesday: 9:00 AM–7:00 PM, 7:30–10:30 PM
  { dayOfWeek: 2, startTime: "09:00", endTime: "19:00" },
  { dayOfWeek: 2, startTime: "19:30", endTime: "22:30" },
  // Wednesday: 9:00 AM–7:00 PM, 7:30–10:30 PM
  { dayOfWeek: 3, startTime: "09:00", endTime: "19:00" },
  { dayOfWeek: 3, startTime: "19:30", endTime: "22:30" },
  // Thursday: 9:00 AM–7:00 PM, 7:30–10:30 PM
  { dayOfWeek: 4, startTime: "09:00", endTime: "19:00" },
  { dayOfWeek: 4, startTime: "19:30", endTime: "22:30" },
  // Friday: 9:00 AM–7:00 PM
  { dayOfWeek: 5, startTime: "09:00", endTime: "19:00" },
  // Saturday: 9:00 AM–7:00 PM, 7:30–10:30 PM
  { dayOfWeek: 6, startTime: "09:00", endTime: "19:00" },
  { dayOfWeek: 6, startTime: "19:30", endTime: "22:30" },
];

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

interface CliOptions {
  apply: boolean;
  resetAvailability: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let apply = false;
  let dryRun = false;
  let resetAvailability = false;

  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--reset-availability") resetAvailability = true;
  }

  return { apply: apply && !dryRun, resetAvailability };
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const totalSlots = PERMANENT_CLASSES.reduce((sum, c) => sum + c.schedules.length, 0);

  console.log("Permanent Schedule Import Preview:");
  console.log(`  mode: ${options.apply ? "APPLY" : "DRY-RUN"}`);
  console.log(`  resetAvailability: ${options.resetAvailability}`);
  console.log(`  classes: ${PERMANENT_CLASSES.length}`);
  console.log(`  scheduleSlots: ${totalSlots}`);
  console.log(`  defaultAvailabilityRules: ${DEFAULT_AVAILABILITY_RULES.length}`);

  if (!options.apply) {
    console.log("\nClasses:");
    for (const c of PERMANENT_CLASSES) {
      const slotStr = c.schedules
        .map((s) => `${DAY_NAMES[s.dayOfWeek]} ${s.startTime}`)
        .join(", ");
      console.log(
        `  ${c.name.padEnd(4)} | ${c.type.padEnd(10)} | ${c.location} | cap=${c.capacity} | dur=${c.duration}m | ${slotStr}`
      );
    }
    console.log("\nDefault Availability Rules:");
    for (const r of DEFAULT_AVAILABILITY_RULES) {
      console.log(`  ${DAY_NAMES[r.dayOfWeek]} ${r.startTime}–${r.endTime}`);
    }
    console.log("\nDry-run complete. Re-run with --apply to write to PostgreSQL.");
    return;
  }

  const connectionString =
    process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    console.error("Missing DATABASE_URL_UNPOOLED or DATABASE_URL.");
    process.exit(1);
  }

  const pool = new Pool({ connectionString, max: 2 });
  const db = drizzle(pool, { schema });

  try {
    const result = await db.transaction(async (tx) => {
      const existingClasses = await tx
        .select({ id: schema.classes.id, name: schema.classes.name })
        .from(schema.classes);

      const classIdByName = new Map<string, number>();
      for (const row of existingClasses) {
        classIdByName.set(row.name.trim().toLowerCase(), row.id);
      }

      let classesInserted = 0;
      let classesSkipped = 0;
      let slotsInserted = 0;
      let slotsSkipped = 0;

      for (const seed of PERMANENT_CLASSES) {
        const key = seed.name.trim().toLowerCase();
        let classId = classIdByName.get(key);

        if (classId === undefined) {
          const [inserted] = await tx
            .insert(schema.classes)
            .values({
              name: seed.name,
              type: seed.type,
              location: seed.location,
              capacity: seed.capacity,
              duration: seed.duration,
            })
            .returning({ id: schema.classes.id });
          classId = inserted.id;
          classIdByName.set(key, classId);
          classesInserted++;
        } else {
          classesSkipped++;
        }

        if (seed.schedules.length > 0) {
          const insertedSlots = await tx
            .insert(schema.classSchedules)
            .values(
              seed.schedules.map((s) => ({
                classId: classId!,
                dayOfWeek: s.dayOfWeek,
                startTime: s.startTime,
              }))
            )
            .onConflictDoNothing()
            .returning({ id: schema.classSchedules.id });

          slotsInserted += insertedSlots.length;
          slotsSkipped += seed.schedules.length - insertedSlots.length;
        }
      }

      let availabilityInserted = 0;
      let availabilitySkipped = 0;

      if (options.resetAvailability) {
        await tx.delete(schema.availabilityRules);
      }

      const [{ value: existingAvailabilityCount }] = await tx
        .select({ value: count() })
        .from(schema.availabilityRules);

      if (existingAvailabilityCount === 0 || options.resetAvailability) {
        const insertedRules = await tx
          .insert(schema.availabilityRules)
          .values(DEFAULT_AVAILABILITY_RULES)
          .onConflictDoNothing()
          .returning({ id: schema.availabilityRules.id });
        availabilityInserted = insertedRules.length;
        availabilitySkipped =
          DEFAULT_AVAILABILITY_RULES.length - insertedRules.length;
      } else {
        availabilitySkipped = DEFAULT_AVAILABILITY_RULES.length;
      }

      const [{ value: finalClasses }] = await tx
        .select({ value: count() })
        .from(schema.classes);
      const [{ value: finalSlots }] = await tx
        .select({ value: count() })
        .from(schema.classSchedules);
      const [{ value: finalRules }] = await tx
        .select({ value: count() })
        .from(schema.availabilityRules);
      const [{ value: finalStudents }] = await tx
        .select({ value: count() })
        .from(schema.students);

      return {
        classesInserted,
        classesSkipped,
        slotsInserted,
        slotsSkipped,
        availabilityInserted,
        availabilitySkipped,
        finalClasses,
        finalSlots,
        finalRules,
        finalStudents,
      };
    });

    console.log("\nImport committed:");
    console.log(`  classesInserted: ${result.classesInserted}, skipped: ${result.classesSkipped}`);
    console.log(`  slotsInserted: ${result.slotsInserted}, skipped: ${result.slotsSkipped}`);
    console.log(
      `  availabilityRulesInserted: ${result.availabilityInserted}, skipped: ${result.availabilitySkipped}`
    );
    console.log("\nDatabase totals:");
    console.log(`  classes: ${result.finalClasses}`);
    console.log(`  class_schedules: ${result.finalSlots}`);
    console.log(`  availability_rules: ${result.finalRules}`);
    console.log(`  students: ${result.finalStudents}`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Schedule import failed:", err);
  process.exit(1);
});
