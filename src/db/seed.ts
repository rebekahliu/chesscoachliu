import { config } from "dotenv";
import { count, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

config({ path: [".env.local", ".env"], quiet: true });

const connectionString =
  process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim();

if (!connectionString) {
  console.error(
    "Missing DATABASE_URL_UNPOOLED or DATABASE_URL.\n" +
      "Add your connection strings to .env.local (recommended: point to a separate Neon branch such as 'dev-seed') before running this script."
  );
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const clearOnly = args.has("--clear");
const shouldReset = args.has("--reset");

const now = new Date();

function currentMonthDate(day: number, hour = 10, minute = 0): Date {
  const safeDay = Math.max(1, Math.min(day, now.getDate()));
  return new Date(now.getFullYear(), now.getMonth(), safeDay, hour, minute, 0, 0);
}

function previousMonthDate(day: number, hour = 10, minute = 0): Date {
  const lastDayPrevMonth = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const safeDay = Math.max(1, Math.min(day, lastDayPrevMonth));
  return new Date(now.getFullYear(), now.getMonth() - 1, safeDay, hour, minute, 0, 0);
}

function monthsAgoDate(monthsAgo: number, day: number, hour = 12, minute = 0): Date {
  const lastDay = new Date(
    now.getFullYear(),
    now.getMonth() - monthsAgo + 1,
    0
  ).getDate();
  const safeDay = Math.max(1, Math.min(day, lastDay));
  return new Date(
    now.getFullYear(),
    now.getMonth() - monthsAgo,
    safeDay,
    hour,
    minute,
    0,
    0
  );
}

async function truncateAll(db: NodePgDatabase<typeof schema>) {
  await db.execute(
    sql`TRUNCATE TABLE grade_rollovers, enrollment_overrides, schedule_overrides, availability_overrides, availability_rules, class_schedules, session_students, sessions, payments, household_payers, incoming_payments, standings, ratings, student_classes, students, households, classes RESTART IDENTITY CASCADE`
  );
}

async function main() {
  const pool = new Pool({ connectionString, max: 2 });
  const db = drizzle(pool, { schema });

  try {
    if (clearOnly) {
      await db.transaction(async (tx) => {
        await truncateAll(tx);
      });
      console.log("Cleared all 8 Chess Coach Liu tables and reset ID sequences.");
      return;
    }

    if (!shouldReset) {
      const [{ value: studentCount }] = await db
        .select({ value: count() })
        .from(schema.students);
      const [{ value: classCount }] = await db
        .select({ value: count() })
        .from(schema.classes);

      if (studentCount > 0 || classCount > 0) {
        console.error(
          `Database already contains data (${studentCount} students, ${classCount} classes). ` +
            'Run "npm run db:seed:reset" to wipe and re-seed, or "npm run db:clear" to clear first.'
        );
        process.exitCode = 1;
        return;
      }
    }

    const counts = await db.transaction(async (tx) => {
      if (shouldReset) {
        await truncateAll(tx);
      }

      const insertedClasses = await tx
        .insert(schema.classes)
        .values([
          {
            name: "Saturday Junior Tactics",
            type: "tactics",
            location: "in person",
            capacity: 12,
            duration: 60,
          },
          {
            name: "Endgame Mastery Seminar",
            type: "endgame",
            location: "online",
            capacity: 8,
            duration: 60,
          },
          {
            name: "Tournament Prep & Middlegame",
            type: "middlegame",
            location: "in person",
            capacity: 10,
            duration: 60,
          },
          {
            name: "Private Coaching (1-on-1)",
            type: "private",
            location: "online",
            capacity: 1,
            duration: 30,
          },
        ])
        .returning({
          id: schema.classes.id,
          name: schema.classes.name,
          duration: schema.classes.duration,
        });

      const [tacticsClass, endgameClass, middlegameClass, privateClass] =
        insertedClasses;

      const scheduleRows: Array<typeof schema.classSchedules.$inferInsert> = [
        // Saturday Junior Tactics: Sat 10:00 AM
        { classId: tacticsClass.id, dayOfWeek: 6, startTime: "10:00" },
        // Endgame Mastery Seminar: Mon & Thu 7:00 PM (multi-slot)
        { classId: endgameClass.id, dayOfWeek: 1, startTime: "19:00" },
        { classId: endgameClass.id, dayOfWeek: 4, startTime: "19:00" },
        // Tournament Prep & Middlegame: Wed 5:30 PM & Sun 2:00 PM (multi-slot)
        { classId: middlegameClass.id, dayOfWeek: 3, startTime: "17:30" },
        { classId: middlegameClass.id, dayOfWeek: 0, startTime: "14:00" },
        // Private Coaching (1-on-1): intentionally unscheduled / Flexible
      ];
      await tx.insert(schema.classSchedules).values(scheduleRows);

      const insertedHouseholds = await tx
        .insert(schema.households)
        .values([
          { parentNames: ["Wei Chen", "Lin Chen"] },
          { parentNames: ["Priya Patel"] },
          { parentNames: ["Carlos Alvarez", "Maria Alvarez"] },
          { parentNames: ["Minho Kim"] },
          { parentNames: ["Sarah Bennett"] },
        ])
        .returning({ id: schema.households.id });

      const [chenHh, patelHh, alvarezHh, kimHh, bennettHh] = insertedHouseholds;

      const insertedStudents = await tx
        .insert(schema.students)
        .values([
          {
            name: "Maya Chen",
            gender: "female",
            householdId: chenHh.id,
            uscfId: "16842109",
            chessComId: "mayachen_chess",
            startDate: "2024-09-14",
            startingRating: 1120,
            birthday: "2016-04-22",
            grade: "4",
            city: "Cupertino",
          },
          {
            name: "Ethan Patel",
            gender: "male",
            householdId: patelHh.id,
            uscfId: "17205388",
            chessComId: "ethanpatel2014",
            startDate: "2024-06-08",
            startingRating: 1380,
            birthday: "2014-11-05",
            grade: "6",
            city: "Sunnyvale",
          },
          {
            name: "Sophia Alvarez",
            gender: "female",
            householdId: alvarezHh.id,
            uscfId: "15983412",
            chessComId: "sophia_qgd",
            startDate: "2023-10-01",
            startingRating: 1750,
            birthday: "2012-08-19",
            grade: "8",
            city: "San Jose",
          },
          {
            name: "Lucas Kim",
            gender: "male",
            householdId: kimHh.id,
            uscfId: "17590244",
            chessComId: "lucaskim_tactics",
            startDate: "2025-01-18",
            startingRating: 920,
            birthday: "2015-02-27",
            grade: "5",
            city: "Palo Alto",
          },
          {
            name: "Chloe Chen",
            gender: "female",
            householdId: chenHh.id,
            uscfId: "18014763",
            chessComId: null,
            startDate: "2025-03-08",
            startingRating: 710,
            birthday: "2017-07-11",
            grade: "3",
            city: "Cupertino",
          },
          {
            name: "Noah Bennett",
            gender: "male",
            householdId: bennettHh.id,
            uscfId: null,
            chessComId: "noahb_online",
            startDate: "2025-05-03",
            startingRating: null,
            birthday: "2013-09-30",
            grade: "7",
            city: "Saratoga",
          },
        ])
        .returning({ id: schema.students.id, name: schema.students.name });

      const [maya, ethan, sophia, lucas, chloe, noah] = insertedStudents;

      const enrollmentRows: Array<typeof schema.studentClasses.$inferInsert> = [
        { studentId: maya.id, classId: tacticsClass.id },
        { studentId: maya.id, classId: endgameClass.id },
        { studentId: ethan.id, classId: tacticsClass.id },
        { studentId: ethan.id, classId: middlegameClass.id },
        { studentId: sophia.id, classId: endgameClass.id },
        { studentId: sophia.id, classId: middlegameClass.id },
        { studentId: sophia.id, classId: privateClass.id },
        { studentId: lucas.id, classId: tacticsClass.id },
        { studentId: lucas.id, classId: endgameClass.id },
        { studentId: chloe.id, classId: tacticsClass.id },
        { studentId: noah.id, classId: endgameClass.id },
        { studentId: noah.id, classId: middlegameClass.id },
      ];
      await tx.insert(schema.studentClasses).values(enrollmentRows);

      const pad2 = (n: number) => String(n).padStart(2, "0");
      const currentSupplementDate = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
      const prevMonthRef = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const prevSupplementDate = `${prevMonthRef.getFullYear()}-${pad2(prevMonthRef.getMonth() + 1)}-01`;

      const ratingRows: Array<typeof schema.ratings.$inferInsert> = [
        // Maya Chen
        { studentId: maya.id, source: "USCF Official", rating: 1350, supplementDate: prevSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: monthsAgoDate(1, 1) },
        { studentId: maya.id, source: "USCF Official", rating: 1384, supplementDate: currentSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: currentMonthDate(1, 9) },
        { studentId: maya.id, source: "USCF", rating: 1185, recordedAt: monthsAgoDate(5, 10) },
        { studentId: maya.id, source: "USCF", rating: 1290, recordedAt: monthsAgoDate(3, 14) },
        { studentId: maya.id, source: "USCF", rating: 1384, isProvisional: false, recordedAt: monthsAgoDate(1, 18) },
        { studentId: maya.id, source: "chess.com", rating: 1410, recordedAt: monthsAgoDate(4, 12) },
        { studentId: maya.id, source: "chess.com", rating: 1522, recordedAt: currentMonthDate(6, 15) },
        // Ethan Patel
        { studentId: ethan.id, source: "USCF Official", rating: 1610, supplementDate: prevSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: monthsAgoDate(1, 1) },
        { studentId: ethan.id, source: "USCF Official", rating: 1592, supplementDate: currentSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: currentMonthDate(1, 9) },
        { studentId: ethan.id, source: "USCF", rating: 1420, recordedAt: monthsAgoDate(6, 8) },
        { studentId: ethan.id, source: "USCF", rating: 1515, recordedAt: monthsAgoDate(3, 21) },
        { studentId: ethan.id, source: "USCF", rating: 1608, isProvisional: false, recordedAt: currentMonthDate(4, 16) },
        { studentId: ethan.id, source: "chess.com", rating: 1680, recordedAt: monthsAgoDate(2, 19) },
        { studentId: ethan.id, source: "chess.com", rating: 1745, recordedAt: currentMonthDate(10, 17) },
        // Sophia Alvarez
        { studentId: sophia.id, source: "USCF Official", rating: 1920, supplementDate: prevSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: monthsAgoDate(1, 1) },
        { studentId: sophia.id, source: "USCF Official", rating: 1948, supplementDate: currentSupplementDate, isProvisional: false, provisionalGames: null, recordedAt: currentMonthDate(1, 9) },
        { studentId: sophia.id, source: "USCF", rating: 1810, recordedAt: monthsAgoDate(5, 15) },
        { studentId: sophia.id, source: "USCF", rating: 1892, recordedAt: monthsAgoDate(2, 22) },
        { studentId: sophia.id, source: "USCF", rating: 1965, isProvisional: false, recordedAt: currentMonthDate(8, 14) },
        { studentId: sophia.id, source: "chess.com", rating: 2040, recordedAt: monthsAgoDate(3, 11) },
        { studentId: sophia.id, source: "chess.com", rating: 2118, recordedAt: currentMonthDate(12, 19) },
        // Lucas Kim
        { studentId: lucas.id, source: "USCF Official", rating: 1080, supplementDate: currentSupplementDate, isProvisional: true, provisionalGames: 14, recordedAt: currentMonthDate(1, 9) },
        { studentId: lucas.id, source: "USCF", rating: 980, isProvisional: true, provisionalGames: 8, recordedAt: monthsAgoDate(4, 20) },
        { studentId: lucas.id, source: "USCF", rating: 1112, isProvisional: true, provisionalGames: 13, recordedAt: monthsAgoDate(2, 12) },
        { studentId: lucas.id, source: "USCF", rating: 1094, isProvisional: true, provisionalGames: 16, recordedAt: monthsAgoDate(1, 25) },
        { studentId: lucas.id, source: "chess.com", rating: 1310, recordedAt: monthsAgoDate(2, 10) },
        { studentId: lucas.id, source: "chess.com", rating: 1288, recordedAt: currentMonthDate(9, 13) },
        // Chloe Brooks (USCF only)
        { studentId: chloe.id, source: "USCF Official", rating: 840, supplementDate: currentSupplementDate, isProvisional: true, provisionalGames: 9, recordedAt: currentMonthDate(1, 9) },
        { studentId: chloe.id, source: "USCF", rating: 740, isProvisional: true, provisionalGames: 5, recordedAt: monthsAgoDate(3, 5) },
        { studentId: chloe.id, source: "USCF", rating: 865, isProvisional: true, provisionalGames: 11, recordedAt: currentMonthDate(5, 11) },
        // Noah Bennett (chess.com only)
        { studentId: noah.id, source: "chess.com", rating: 1350, recordedAt: monthsAgoDate(3, 17) },
        { studentId: noah.id, source: "chess.com", rating: 1462, recordedAt: currentMonthDate(7, 18) },
      ];
      await tx.insert(schema.ratings).values(ratingRows);

      const standingRows: Array<typeof schema.standings.$inferInsert> = [
        {
          studentId: maya.id,
          type: "USCF under 10 top 100",
          datetime: monthsAgoDate(2, 1, 9),
          ranking: 64,
        },
        {
          studentId: maya.id,
          type: "USCF girls top 100",
          datetime: currentMonthDate(2, 9),
          ranking: 42,
        },
        {
          studentId: ethan.id,
          type: "USCF under 12 top 100",
          datetime: currentMonthDate(3, 9),
          ranking: 78,
        },
        {
          studentId: sophia.id,
          type: "USCF women's top 100",
          datetime: monthsAgoDate(1, 1, 9),
          ranking: 35,
        },
        {
          studentId: sophia.id,
          type: "USCF top 100",
          datetime: currentMonthDate(1, 9),
          ranking: 89,
        },
        {
          studentId: chloe.id,
          type: "USCF under 10 top 100",
          datetime: monthsAgoDate(1, 15, 9),
          ranking: 93,
        },
      ];
      await tx.insert(schema.standings).values(standingRows);

      const insertedSessions = await tx
        .insert(schema.sessions)
        .values([
          // Previous month (2 sessions)
          {
            classId: tacticsClass.id,
            className: tacticsClass.name,
            title: tacticsClass.name,
            duration: tacticsClass.duration,
            datetime: previousMonthDate(14, 10, 0),
          },
          {
            classId: endgameClass.id,
            className: endgameClass.name,
            title: endgameClass.name,
            duration: endgameClass.duration,
            datetime: previousMonthDate(21, 17, 30),
          },
          // Current month (4 sessions)
          {
            classId: tacticsClass.id,
            className: tacticsClass.name,
            title: tacticsClass.name,
            duration: tacticsClass.duration,
            datetime: currentMonthDate(3, 10, 0),
          },
          {
            classId: middlegameClass.id,
            className: middlegameClass.name,
            title: middlegameClass.name,
            duration: middlegameClass.duration,
            datetime: currentMonthDate(7, 16, 0),
          },
          {
            classId: endgameClass.id,
            className: endgameClass.name,
            title: endgameClass.name,
            duration: endgameClass.duration,
            datetime: currentMonthDate(12, 17, 30),
          },
          {
            classId: privateClass.id,
            className: privateClass.name,
            title: privateClass.name,
            duration: privateClass.duration,
            datetime: currentMonthDate(16, 15, 0),
          },
        ])
        .returning({ id: schema.sessions.id });

      const [prevTactics, prevEndgame, currTactics, currMiddle, currEndgame, currPrivate] =
        insertedSessions;

      const sessionStudentRows: Array<typeof schema.sessionStudents.$inferInsert> = [
        // Previous month Tactics
        { sessionId: prevTactics.id, studentId: maya.id },
        { sessionId: prevTactics.id, studentId: ethan.id },
        { sessionId: prevTactics.id, studentId: lucas.id },
        { sessionId: prevTactics.id, studentId: chloe.id },
        // Previous month Endgame
        { sessionId: prevEndgame.id, studentId: maya.id },
        { sessionId: prevEndgame.id, studentId: sophia.id },
        { sessionId: prevEndgame.id, studentId: noah.id },
        // Current month Tactics
        { sessionId: currTactics.id, studentId: maya.id },
        { sessionId: currTactics.id, studentId: ethan.id },
        { sessionId: currTactics.id, studentId: chloe.id },
        // Current month Middlegame
        { sessionId: currMiddle.id, studentId: ethan.id },
        { sessionId: currMiddle.id, studentId: sophia.id },
        { sessionId: currMiddle.id, studentId: noah.id },
        // Current month Endgame
        { sessionId: currEndgame.id, studentId: maya.id },
        { sessionId: currEndgame.id, studentId: sophia.id },
        { sessionId: currEndgame.id, studentId: lucas.id },
        { sessionId: currEndgame.id, studentId: noah.id },
        // Current month Private
        { sessionId: currPrivate.id, studentId: sophia.id },
      ];
      await tx.insert(schema.sessionStudents).values(sessionStudentRows);

      const paymentRows: Array<typeof schema.payments.$inferInsert> = [
        // Previous month
        {
          householdId: chenHh.id,
          payerName: "Wei Chen",
          datetime: previousMonthDate(5, 11, 0),
          amount: "400.00",
          source: "zelle",
          note: "Maya and Chloe monthly tuition",
        },
        {
          householdId: patelHh.id,
          payerName: "Priya Patel",
          datetime: previousMonthDate(10, 14, 30),
          amount: "320.00",
          source: "paypal",
        },
        {
          householdId: alvarezHh.id,
          payerName: "Maria Alvarez",
          datetime: previousMonthDate(18, 9, 15),
          amount: "450.00",
          source: "zelle",
          note: "Includes private lesson credit",
        },
        // Current month
        {
          householdId: chenHh.id,
          payerName: "Lin Chen",
          datetime: currentMonthDate(2, 10, 45),
          amount: "240.00",
          source: "zelle",
          note: "Maya and Chloe deposit",
        },
        {
          householdId: patelHh.id,
          payerName: "Priya Patel",
          datetime: currentMonthDate(4, 18, 20),
          amount: "320.00",
          source: "paypal",
        },
        {
          householdId: alvarezHh.id,
          payerName: "Carlos Alvarez",
          datetime: currentMonthDate(6, 12, 0),
          amount: "480.00",
          source: "paypal",
        },
        {
          householdId: kimHh.id,
          payerName: "Minho Kim",
          datetime: currentMonthDate(9, 15, 10),
          amount: "280.00",
          source: "cash",
        },
        {
          householdId: bennettHh.id,
          payerName: "Sarah Bennett",
          datetime: currentMonthDate(11, 16, 40),
          amount: "220.00",
          source: "zelle",
        },
      ];
      await tx.insert(schema.payments).values(paymentRows);

      return {
        classes: insertedClasses.length,
        class_schedules: scheduleRows.length,
        households: insertedHouseholds.length,
        students: insertedStudents.length,
        student_classes: enrollmentRows.length,
        ratings: ratingRows.length,
        standings: standingRows.length,
        sessions: insertedSessions.length,
        session_students: sessionStudentRows.length,
        payments: paymentRows.length,
      };
    });

    console.log("Seeded Chess Coach Liu database:");
    for (const [table, rowCount] of Object.entries(counts)) {
      console.log(`  ${table}: ${rowCount}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Seed script failed:", err);
  process.exit(1);
});
