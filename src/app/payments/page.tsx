import { connection } from "next/server";
import { Suspense } from "react";
import PaymentsClient from "@/components/PaymentsClient";
import { getPaymentsBookkeeping } from "@/lib/data";
import { parsePositiveIntId } from "@/lib/validation";

async function PaymentsLoader({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<{ month?: string; student?: string }>;
}) {
  await connection();
  const sp = await searchParamsPromise;
  const month = typeof sp.month === "string" ? sp.month : undefined;
  const initialStudentId =
    typeof sp.student === "string" ? parsePositiveIntId(sp.student) : null;
  const data = await getPaymentsBookkeeping(month);

  return (
    <PaymentsClient
      dbStatus={data.dbStatus}
      bookkeeping={data.bookkeeping}
      students={data.students}
      initialStudentId={initialStudentId}
    />
  );
}

export default function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; student?: string }>;
}) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading payments…</div>}>
      <PaymentsLoader searchParamsPromise={searchParams} />
    </Suspense>
  );
}
