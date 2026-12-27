import { connection } from "next/server";
import { Suspense } from "react";
import PaymentsClient from "@/components/PaymentsClient";
import {
  getPaymentsBookkeeping,
  getPendingIncomingPaymentsData,
} from "@/lib/data";
import { parsePositiveIntId } from "@/lib/validation";

async function PaymentsLoader({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{
    month?: string;
    household?: string;
    student?: string;
  }>;
}) {
  await connection();
  const sp = await searchParamsPromise;
  const month = typeof sp.month === "string" ? sp.month : undefined;
  const explicitHouseholdId =
    typeof sp.household === "string" ? parsePositiveIntId(sp.household) : null;
  const legacyStudentId =
    typeof sp.student === "string" ? parsePositiveIntId(sp.student) : null;

  const [data, incoming] = await Promise.all([
    getPaymentsBookkeeping(month),
    getPendingIncomingPaymentsData(),
  ]);

  let initialHouseholdId = explicitHouseholdId;
  if (initialHouseholdId === null && legacyStudentId !== null) {
    const matchedStudent = data.students.find((s) => s.id === legacyStudentId);
    if (matchedStudent && matchedStudent.householdId !== null) {
      initialHouseholdId = matchedStudent.householdId;
    }
  }

  return (
    <PaymentsClient
      dbStatus={data.dbStatus}
      bookkeeping={data.bookkeeping}
      households={data.households}
      students={data.students}
      initialHouseholdId={initialHouseholdId}
      pendingIncomingPayments={incoming.pendingIncomingPayments}
      householdPayers={incoming.householdPayers}
      resendConfig={incoming.resendConfig}
    />
  );
}

export default function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    month?: string;
    household?: string;
    student?: string;
  }>;
}) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading payments…</div>}>
      <PaymentsLoader searchParamsPromise={searchParams} />
    </Suspense>
  );
}
