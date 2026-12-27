import assert from "node:assert/strict";
import { computeMonthlyBookkeeping, toYearMonthKey } from "../src/lib/billing";
import { getCurrentPacificTime } from "../src/lib/pacific-time";
import { parsePaymentEmail } from "../src/lib/payment-email-parser";
import {
  findPossibleDuplicatePayment,
  matchIncomingPaymentToHousehold,
} from "../src/lib/payment-matcher";
import {
  matchesAllowedForwarders,
  matchesConfiguredReceivingAddress,
  signSvixWebhookForTest,
  verifySvixWebhookSignature,
} from "../src/lib/resend-inbound";

function toPacificDate(dt: Date): string {
  return getCurrentPacificTime(dt).date;
}

const households = [
  { id: 10, parentNames: ["Chiao Sun", "Wei Sun"] },
  { id: 20, parentNames: ["Ming Hong"] },
  { id: 30, parentNames: ["David Chen", "Lin Chen"] },
  { id: 40, parentNames: ["Grace Li"] },
];

const students = [
  { id: 1, name: "Andrew Sun", isActive: true, householdId: 10 },
  { id: 2, name: "Aurora Sun", isActive: true, householdId: 10 },
  { id: 3, name: "Eason Hong", isActive: true, householdId: 20 },
  { id: 4, name: "Kevin Chen", isActive: true, householdId: 30 },
  { id: 5, name: "Maya Unassigned", isActive: true, householdId: null },
  { id: 6, name: "Lucas Li", isActive: true, householdId: 40 },
];

// 1. Double-forwarded Wells Fargo Zelle (matches parent name directly)
{
  const parsed = parsePaymentEmail({
    from: "coach.forward@gmail.com",
    subject: "Fwd: Fw: You received money with Zelle",
    receivedAt: "2026-12-27T10:03:21.999Z",
    text: `---------- Forwarded message ---------
From: coach parent <coach_yahoo@yahoo.com>
Date: Sun, Dec 27, 2026 at 1:27\u202fAM
Subject: Fw: You received money with Zelle
To: Coach <coach.forward@gmail.com>

Sent from Yahoo Mail for iPhone
<https://mail.onelink.me/107872968>

Begin forwarded message:

On Wednesday, December 23, 2026, 3:07 AM, Wells Fargo <
alerts@notify.wellsfargo.com> wrote:

[image: Wells Fargo home page] <https://www.wellsfargo.com>
CHIAO SUN sent you $290.00

Date: *12/22/2026*

Confirmation: *BACmfzypmt4k*

Memo: *Andrew and Aurora December*

We deposited the money into your Wells Fargo account ending in ...6392.`,
  });

  assert.equal(parsed.parsedSource, "zelle");
  assert.equal(parsed.parseStatus, "parsed");
  assert.equal(parsed.amount, 290);
  assert.equal(parsed.payerName, "CHIAO SUN");
  assert.equal(parsed.transactionRef, "BACmfzypmt4k");
  assert.equal(parsed.memo, "Andrew and Aurora December");
  assert.equal(toPacificDate(parsed.paymentDatetime!), "2026-12-22");
  assert.equal(toYearMonthKey(parsed.paymentDatetime!), "2026-12");

  const match = matchIncomingPaymentToHousehold(parsed, [], households, students);
  assert.equal(match.suggestedHouseholdId, 10);
  assert.deepEqual(match.matchedStudentIds.sort(), [1, 2]);
  assert.equal(match.matchReason, "parent_name_match");
  console.log("PASS: double-forwarded Wells Fargo Zelle + parent name match");
}

// 1b. Sibling memo fallback when sender name does not match parentNames
{
  const match = matchIncomingPaymentToHousehold(
    {
      parsedSource: "zelle",
      payerName: "Grandma Lin",
      payerEmail: null,
      memo: "Andrew and Aurora December",
    },
    [],
    households,
    students
  );
  assert.equal(match.suggestedHouseholdId, 10);
  assert.deepEqual(match.matchedStudentIds.sort(), [1, 2]);
  assert.equal(match.matchReason, "students_in_memo");
  console.log("PASS: sibling memo fallback resolves to single household");
}

// 1c. Unassigned student in memo still returns matchedStudentIds hint
{
  const match = matchIncomingPaymentToHousehold(
    {
      parsedSource: "zelle",
      payerName: "Unknown Sender",
      payerEmail: null,
      memo: "Maya December",
    },
    [],
    households,
    students
  );
  assert.equal(match.suggestedHouseholdId, null);
  assert.deepEqual(match.matchedStudentIds, [5]);
  assert.equal(match.matchReason, null);
  console.log("PASS: unassigned student in memo returns hint");
}

// 2. Double-forwarded PayPal Personal
{
  const parsed = parsePaymentEmail({
    from: "coach.forward@gmail.com",
    subject: "Fwd: Fw: Ming Hong sent you $45.00\u00a0USD",
    receivedAt: "2026-12-27T10:03:18.653Z",
    text: `---------- Forwarded message ---------
From: coach parent <coach_yahoo@yahoo.com>
Date: Sun, Dec 27, 2026 at 1:26\u202fAM
Subject: Fw: Ming Hong sent you $45.00 USD
To: Coach <coach.forward@gmail.com>

Sent from Yahoo Mail for iPhone

Begin forwarded message:

On Thursday, December 24, 2026, 2:31 PM, service@paypal.com <
service@paypal.com> wrote:

Hello, Coach
[image: PayPal]

Ming Hong sent you $45.00\u00a0USD

*Amount*

$45.00 USD

*Note from Ming Hong*

Eason - Dec 23rd

*Transaction date*

December 23, 2026

*Transaction ID*

9JW40156272487016

*Smart money tip*

Earn cash back.`,
  });

  assert.equal(parsed.parsedSource, "paypal");
  assert.equal(parsed.parseStatus, "parsed");
  assert.equal(parsed.amount, 45);
  assert.equal(parsed.payerName, "Ming Hong");
  assert.equal(parsed.transactionRef, "9JW40156272487016");
  assert.equal(parsed.memo, "Eason - Dec 23rd");
  assert.equal(toPacificDate(parsed.paymentDatetime!), "2026-12-23");

  const match = matchIncomingPaymentToHousehold(parsed, [], households, students);
  assert.equal(match.suggestedHouseholdId, 20);
  assert.equal(match.matchReason, "parent_name_match");
  console.log("PASS: double-forwarded PayPal Personal + parent match");
}

// 3. Direct (non-forwarded) Chase Zelle HTML-only email + last name match
{
  const parsed = parsePaymentEmail({
    from: "no-reply@alertsp.chase.com",
    subject: "You received $160.00 from Jane Chen via Zelle",
    receivedAt: "2026-12-20T18:00:00Z",
    html: `<html><body><div><p>Zelle alert</p><p>You received $160.00 from Jane Chen</p><p>Confirmation number: CHASE998877</p><p>Memo: December lessons</p></div></body></html>`,
  });

  assert.equal(parsed.parsedSource, "zelle");
  assert.equal(parsed.parseStatus, "parsed");
  assert.equal(parsed.amount, 160);
  assert.equal(parsed.payerName, "Jane Chen");
  assert.equal(parsed.transactionRef, "CHASE998877");
  assert.equal(parsed.memo, "December lessons");

  const match = matchIncomingPaymentToHousehold(parsed, [], households, students);
  assert.equal(match.suggestedHouseholdId, 30);
  assert.equal(match.matchReason, "last_name_match");
  console.log("PASS: direct Chase Zelle HTML-only + last name match");
}

// 4. Remembered household payer email takes priority over name/memo heuristics
{
  const match = matchIncomingPaymentToHousehold(
    {
      parsedSource: "paypal",
      payerName: "Jane Doe",
      payerEmail: "jane.doe@example.com",
      memo: "Eason lessons",
    },
    [
      {
        householdId: 30,
        source: "paypal",
        payerNameNormalized: "jane doe",
        payerEmailNormalized: "jane.doe@example.com",
      },
    ],
    households,
    students
  );
  assert.equal(match.suggestedHouseholdId, 30);
  assert.equal(match.matchReason, "remembered_email");
  console.log("PASS: remembered household payer email priority");
}

// 5. PayPal outgoing payment warning
{
  const parsed = parsePaymentEmail({
    from: "service@paypal.com",
    subject: "Receipt for your payment to Acme Store",
    receivedAt: "2026-12-20T18:00:00Z",
    text: "You sent a payment of $25.00 USD to Acme Store.\n\n*Transaction ID*\n\nOUT12345",
  });
  assert.equal(parsed.parsedSource, "paypal");
  assert.equal(parsed.parseStatus, "outgoing_warning");
  assert.equal(parsed.amount, 25);
  assert.equal(parsed.transactionRef, "OUT12345");
  console.log("PASS: outgoing PayPal warning");
}

// 6. Unrecognized email preserves raw text as partial
{
  const parsed = parsePaymentEmail({
    from: "someone@example.com",
    subject: "Check received",
    receivedAt: "2026-12-20T18:00:00Z",
    text: "Hey coach, I sent $80.00 earlier today.",
  });
  assert.equal(parsed.parsedSource, null);
  assert.equal(parsed.parseStatus, "partial");
  assert.equal(parsed.amount, 80);
  assert.match(parsed.rawText, /sent \$80\.00/);
  console.log("PASS: unknown email partial fallback");
}

// 7. Duplicate payment detection (±3 days, exact cents, household)
{
  const dup = findPossibleDuplicatePayment(
    {
      amount: 290,
      parsedSource: "zelle",
      paymentDatetime: "2026-12-23T20:00:00Z",
      suggestedHouseholdId: 10,
    },
    [
      {
        id: 10,
        householdId: 10,
        householdLabel: "Chiao Sun & Wei Sun",
        payerName: "Wei Sun",
        amount: 290,
        source: "zelle",
        datetime: "2026-12-24T12:00:00Z",
      },
    ]
  );
  assert.equal(dup?.paymentId, 10);
  assert.equal(dup?.householdId, 10);
  console.log("PASS: household duplicate payment detection");
}

// 8. Receiving address & forwarder filtering
{
  assert.equal(
    matchesConfiguredReceivingAddress(
      ["Coach Payments <chesscoachliupayments.test@venaisgou.resend.app>"],
      "chesscoachliupayments.test@venaisgou.resend.app"
    ),
    true
  );
  assert.equal(
    matchesConfiguredReceivingAddress(
      ["chesscoachliupayments.test@venaisgou.resend.app"],
      "chesscoachliupayments@venaisgou.resend.app"
    ),
    false
  );
  assert.equal(
    matchesAllowedForwarders("Coach <a@yahoo.com>", "a@yahoo.com, b@gmail.com"),
    true
  );
  assert.equal(
    matchesAllowedForwarders("stranger@spam.com", "a@yahoo.com, b@gmail.com"),
    false
  );
  console.log("PASS: receiving address & forwarder filters");
}

// 9. Svix sign & verify round-trip + tamper rejection
{
  const secret = `whsec_${Buffer.from("test-secret-bytes-1234567890").toString("base64")}`;
  const body = JSON.stringify({ type: "email.received", data: { email_id: "abc" } });
  const headers = signSvixWebhookForTest(body, secret);
  verifySvixWebhookSignature(
    body,
    {
      id: headers["svix-id"],
      timestamp: headers["svix-timestamp"],
      signature: headers["svix-signature"],
    },
    secret
  );
  assert.throws(() =>
    verifySvixWebhookSignature(
      `${body} `,
      {
        id: headers["svix-id"],
        timestamp: headers["svix-timestamp"],
        signature: headers["svix-signature"],
      },
      secret
    )
  );
  console.log("PASS: Svix HMAC verify round-trip & tamper rejection");
}

// 10. Household bookkeeping: 2 parents + 2 siblings same session + unassigned student
{
  const result = computeMonthlyBookkeeping({
    selectedMonth: "2026-12",
    currentMonth: "2026-12",
    households,
    students,
    classes: [{ id: 1, name: "Group A", location: "online", duration: 60 }],
    sessions: [
      // 3 attendees => $40/student (Andrew, Aurora, Maya Unassigned) => $120 earned total
      {
        id: 100,
        classId: 1,
        datetime: "2026-12-10T20:00:00Z",
        duration: null,
        pricePerStudent: null,
      },
    ],
    sessionAttendances: [
      { sessionId: 100, studentId: 1 }, // Andrew Sun (hh 10)
      { sessionId: 100, studentId: 2 }, // Aurora Sun (hh 10)
      { sessionId: 100, studentId: 5 }, // Maya Unassigned (null)
    ],
    payments: [
      // Mom pays $50, Dad pays $40 => $90 total paid for hh 10 (owes $80, net +$10 credit)
      {
        id: 1,
        householdId: 10,
        payerName: "Chiao Sun",
        datetime: "2026-12-12T19:00:00Z",
        amount: 50,
        source: "zelle",
        note: "Mom deposit",
      },
      {
        id: 2,
        householdId: 10,
        payerName: "Wei Sun",
        datetime: "2026-12-15T19:00:00Z",
        amount: 40,
        source: "paypal",
        note: "Dad balance",
      },
    ],
  });

  const sunRow = result.householdRows.find((r) => r.householdId === 10);
  assert.ok(sunRow, "Sun household row should exist");
  assert.equal(sunRow.householdLabel, "Chiao Sun & Wei Sun");
  assert.equal(sunRow.monthSessionCount, 2); // Andrew + Aurora (once each, never doubled for 2 parents)
  assert.equal(sunRow.monthCharged, 80); // 2 * $40
  assert.equal(sunRow.monthPaid, 90); // $50 + $40
  assert.equal(sunRow.endingBalance, 10);
  assert.equal(sunRow.status, "overpaid");

  assert.equal(result.kpis.earned, 120); // 3 * $40 (includes unassigned student)
  assert.equal(result.kpis.collected, 90);
  assert.equal(result.kpis.totalOverpaid, 10);
  assert.equal(result.kpis.totalOwed, 40); // Maya Unassigned
  assert.equal(result.kpis.unassignedOwedCount, 1);
  assert.equal(result.kpis.unassignedOwedTotal, 40);
  assert.equal(result.unassignedStudentRows.length, 1);
  assert.equal(result.unassignedStudentRows[0].studentId, 5);
  assert.equal(result.unassignedStudentRows[0].totalUnpaid, 40);
  console.log("PASS: household bookkeeping (multi-parent, siblings, unassigned student)");
}

// 11. Reversed/comma name, middle initial, and 2-letter surname household matching
{
  const reversed = matchIncomingPaymentToHousehold(
    {
      parsedSource: "paypal",
      payerName: "Hong, Ming",
      payerEmail: null,
      memo: null,
    },
    [],
    households,
    students
  );
  assert.equal(reversed.suggestedHouseholdId, 20);
  assert.equal(reversed.matchReason, "parent_name_match");

  const withInitial = matchIncomingPaymentToHousehold(
    {
      parsedSource: "paypal",
      payerName: "Ming C. Hong",
      payerEmail: null,
      memo: null,
    },
    [],
    households,
    students
  );
  assert.equal(withInitial.suggestedHouseholdId, 20);
  assert.equal(withInitial.matchReason, "parent_name_match");

  const shortSurname = matchIncomingPaymentToHousehold(
    {
      parsedSource: "paypal",
      payerName: "Wei Li",
      payerEmail: null,
      memo: null,
    },
    [],
    households,
    students
  );
  assert.equal(shortSurname.suggestedHouseholdId, 40);
  assert.equal(shortSurname.matchReason, "last_name_match");
  console.log("PASS: reversed/comma name, middle initial & 2-letter surname household matching");
}

console.log("\nAll payment parser, matcher & household billing tests passed!");
