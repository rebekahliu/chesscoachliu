import { connection } from "next/server";
import { Suspense } from "react";
import PaymentsClient from "@/components/PaymentsClient";
import { getPaymentsList } from "@/lib/data";

async function PaymentsLoader() {
  await connection();
  const data = await getPaymentsList();

  return (
    <PaymentsClient
      dbStatus={data.dbStatus}
      initialPayments={data.payments}
      students={data.students}
      summary={data.summary}
    />
  );
}

export default function PaymentsPage() {
  return (
    <Suspense fallback={<div className="fallback-card">Loading payments…</div>}>
      <PaymentsLoader />
    </Suspense>
  );
}
