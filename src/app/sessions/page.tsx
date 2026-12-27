import { connection } from "next/server";
import { Suspense } from "react";
import SessionsClient from "@/components/SessionsClient";
import { getSessionsList } from "@/lib/data";

async function SessionsLoader() {
  await connection();
  const data = await getSessionsList();

  return (
    <SessionsClient
      dbStatus={data.dbStatus}
      initialSessions={data.sessions}
      classes={data.classes}
      students={data.students}
      enrollmentOverrides={data.enrollmentOverrides}
    />
  );
}

export default function SessionsPage() {
  return (
    <Suspense fallback={<div className="fallback-card">Loading sessions…</div>}>
      <SessionsLoader />
    </Suspense>
  );
}
