import { connection } from "next/server";
import { Suspense } from "react";
import StudentSummaryClient from "@/components/StudentSummaryClient";
import { getStudentsSummary } from "@/lib/data";

async function StudentSummaryLoader() {
  await connection();
  const data = await getStudentsSummary();

  return (
    <StudentSummaryClient
      dbStatus={data.dbStatus}
      initialStudents={data.students}
      classes={data.classes}
      renderedAt={new Date().toISOString()}
    />
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="fallback-card">Loading students…</div>}>
      <StudentSummaryLoader />
    </Suspense>
  );
}
