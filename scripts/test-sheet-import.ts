import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRankSheetRows } from "../src/lib/sheet-import";

function makeRow(fields: {
  name?: string;
  colC?: string;
  uscf?: string;
  girl?: string;
  cc?: string;
  start?: string;
  grade?: string;
  dob?: string;
  city?: string;
}): string[] {
  const row = Array.from({ length: 28 }, () => "");
  if (fields.name !== undefined) row[0] = fields.name;
  if (fields.colC !== undefined) row[2] = fields.colC;
  if (fields.uscf !== undefined) row[5] = fields.uscf;
  if (fields.girl !== undefined) row[12] = fields.girl;
  if (fields.cc !== undefined) row[14] = fields.cc;
  if (fields.start !== undefined) row[21] = fields.start;
  if (fields.grade !== undefined) row[23] = fields.grade;
  if (fields.dob !== undefined) row[24] = fields.dob;
  if (fields.city !== undefined) row[26] = fields.city;
  return row;
}

function testSyntheticEdgeCases() {
  const header = Array.from({ length: 28 }, () => "");
  const rows: string[][] = [header];

  // Active rows (2..4)
  rows.push(
    makeRow({
      name: "E1 Parker, Elena",
      colC: "1050",
      uscf: "90000001",
      girl: "1",
      start: "3/26/2023",
      grade: "7",
      dob: "10/15/2013",
      city: "Pleasanton",
    })
  );
  rows.push(
    makeRow({
      name: "G11 Foster, Ash",
      colC: "",
      uscf: "90000002",
      start: "3/12/2025",
      grade: "5",
      dob: "12/1/2014",
      city: "Sunnyvale",
    })
  );
  // END sentinel on row 4
  rows.push(makeRow({ uscf: "END" }));

  // Inactive rows (5..21)
  const inactiveStart = 5;
  rows.push(
    makeRow({
      name: "?M3 Nguyen, Jayden",
      colC: "105",
      uscf: "90000003",
      cc: "example_first / example_second",
      start: "5/1/2020",
      grade: "P",
      dob: "2017/3/30",
      city: "Palo Alto",
    })
  );
  rows.push(
    makeRow({
      name: "?M Nguyen, Jayden",
      colC: "180",
      uscf: "90000003",
      start: "8/1/2020",
    })
  );
  rows.push(makeRow({ name: "G?Lin, Alex", colC: "357", dob: "3/21/2013" }));
  rows.push(
    makeRow({
      name: "S G8? 24 Park, Mia",
      colC: "Level 9",
      grade: "16",
      cc: "0",
      dob: "11",
    })
  );
  rows.push(
    makeRow({
      name: "GNEW Kim, Aiden",
      colC: "1082",
      cc: "10",
      dob: "?/?/2013",
    })
  );
  rows.push(
    makeRow({
      name: "G16 O2 Brooks, Leo",
      colC: "K01-90000004",
      dob: "2017",
    })
  );
  rows.push(
    makeRow({
      name: "T1 Hayes, Sam",
      colC: "Unknown",
      dob: "12/2014",
    })
  );
  rows.push(
    makeRow({
      name: "G26 Reed, Kai $40 not pay note",
      start: "1/5/2024",
    })
  );
  rows.push(makeRow({ name: "S G30 Ortiz, Ben 8/16" }));
  rows.push(makeRow({ name: "S G?26 Ross, Max after 6/14" }));
  rows.push(makeRow({ name: "?G? Bell, Anna the end of July" }));
  rows.push(makeRow({ name: "S G19 Diaz, Matt ?" }));
  rows.push(makeRow({ name: "G11 Cole. Alice 5/27-8/19", dob: "2/28/2017" }));
  rows.push(makeRow({ name: "G12 Cole, Alice", dob: "4/30/2021" }));
  rows.push(makeRow({ name: "ETHAN R GRANT", uscf: "90000005" }));
  // Overlap with active Ash Foster (should backfill active startingRating=892)
  rows.push(
    makeRow({
      name: "? G25? Foster, Ash",
      colC: "892",
      uscf: "90000002",
      dob: "12/2014",
    })
  );
  // Overlap with active Elena Parker (should NOT overwrite active startingRating=1050)
  rows.push(
    makeRow({
      name: "G? 13 Parker, Elena",
      colC: "999",
      uscf: "90000001",
      dob: "10/15/2013",
    })
  );

  // Duplicate with matching/missing start date -> keep min startingRating
  rows.push(
    makeRow({
      name: "G12 Verma, Maya",
      colC: "748",
      uscf: "90000006",
      dob: "5/30/2013",
    })
  );
  rows.push(
    makeRow({
      name: "G? Verma, Maya",
      colC: "448",
      uscf: "90000006",
    })
  );

  const inactiveEnd = rows.length;
  const result = parseRankSheetRows(rows, {
    includeActive: true,
    inactiveRowRange: { startRow: inactiveStart, endRow: inactiveEnd },
  });

  assert.equal(result.stoppedAtEndRow, 4);
  assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
  assert.equal(result.skippedActiveOverlapCount, 2);
  assert.equal(result.deduplicatedInactiveCount, 2);

  const active = result.records.filter((r) => r.isActive);
  assert.equal(active.length, 2);
  const elena = active.find((r) => r.uscfId === "90000001");
  assert.ok(elena);
  assert.equal(elena.startingRating, 1050);
  assert.equal(elena.gender, "female");

  const ash = active.find((r) => r.uscfId === "90000002");
  assert.ok(ash);
  assert.equal(ash.startingRating, 892, "should backfill active startingRating from overlap");

  const inactive = result.records.filter((r) => !r.isActive);
  const jayden = inactive.find((r) => r.uscfId === "90000003");
  assert.ok(jayden);
  assert.equal(jayden.name, "Jayden Nguyen");
  assert.equal(jayden.startingRating, 105, "earlier startDate wins");
  assert.equal(jayden.chessComId, "example_second");
  assert.equal(jayden.grade, "Pre-K");
  assert.equal(jayden.birthday, "2017-03-30");

  const byName = new Map<string, typeof inactive>();
  for (const r of inactive) {
    const list = byName.get(r.name) ?? [];
    list.push(r);
    byName.set(r.name, list);
  }

  assert.ok(byName.has("Alex Lin"));
  const mia = byName.get("Mia Park")?.[0];
  assert.ok(mia);
  assert.equal(mia.startingRating, null);
  assert.equal(mia.grade, null);
  assert.equal(mia.chessComId, null);
  assert.equal(mia.birthday, null);

  assert.equal(byName.get("Aiden Kim")?.[0].chessComId, null);
  assert.equal(byName.get("Leo Brooks")?.[0].startingRating, null);
  assert.equal(byName.get("Sam Hayes")?.[0].startingRating, null);
  assert.ok(byName.has("Kai Reed"));
  assert.ok(byName.has("Ben Ortiz"));
  assert.ok(byName.has("Max Ross"));
  assert.ok(byName.has("Anna Bell"));
  assert.ok(byName.has("Matt Diaz"));
  assert.ok(byName.has("Ethan R Grant"));

  const aliceColes = byName.get("Alice Cole") ?? [];
  assert.equal(aliceColes.length, 2, "distinct DOB Alice Coles must NOT merge");

  const maya = inactive.find((r) => r.uscfId === "90000006");
  assert.ok(maya);
  assert.equal(maya.startingRating, 448, "missing startDate picks lower rating");

  console.log("PASS: testSyntheticEdgeCases");
}

function testRealRankSheet() {
  const sheetPath = process.env.RANK_SHEET_PATH?.trim();
  if (!sheetPath) {
    console.log("SKIP: testRealRankSheet (set RANK_SHEET_PATH to run)");
    return;
  }

  const raw = readFileSync(sheetPath, "utf8").replace(/^\uFEFF/, "");
  const rows = JSON.parse(raw) as unknown[][];

  const result = parseRankSheetRows(rows, {
    includeActive: true,
    inactiveRowRange: { startRow: 200, endRow: 980 },
  });

  assert.equal(result.errors.length, 0, JSON.stringify(result.errors, null, 2));
  assert.ok(result.stoppedAtEndRow !== null && result.stoppedAtEndRow > 1);

  const active = result.records.filter((r) => r.isActive);
  const inactive = result.records.filter((r) => !r.isActive);

  assert.ok(active.length > 0, "Expected at least one active record");
  assert.ok(inactive.length > 0, "Expected at least one inactive record");

  // Verify no leftover class codes, question marks, dollar notes, or date suffixes in cleaned names
  const badNames: string[] = [];
  for (const r of result.records) {
    if (
      /[\?\$\d\/]/.test(r.name) ||
      /^(?:[EGMS]\d+|ON|GNEW|O2|O3|T1|S|A)\s+/.test(r.name) ||
      /\b(?:after|the end of|June|July|back)\b/i.test(r.name)
    ) {
      badNames.push(`R${r.rowNumber}: dirty name`);
    }
  }
  assert.equal(badNames.length, 0, `Dirty cleaned names found: ${badNames.join(", ")}`);

  const activeWithStartRating = active.filter((r) => r.startingRating !== null).length;
  const inactiveWithStartRating = inactive.filter((r) => r.startingRating !== null).length;
  assert.ok(activeWithStartRating > 0, "Expected active starting ratings");
  assert.ok(inactiveWithStartRating > 0, "Expected inactive starting ratings");

  console.log(
    `PASS: testRealRankSheet (active=${active.length}, inactive=${inactive.length}, deduped=${result.deduplicatedInactiveCount}, overlaps=${result.skippedActiveOverlapCount}, startRatings active=${activeWithStartRating}/inactive=${inactiveWithStartRating})`
  );
}

testSyntheticEdgeCases();
testRealRankSheet();
