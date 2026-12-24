import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import DbBanner from "@/components/DbBanner";
import StudentDetailClient from "@/components/StudentDetailClient";
import { getStudentDetail } from "@/lib/data";
import { parsePositiveIntId } from "@/lib/validation";

async function StudentDetailLoader({ idPromise }: { idPromise: Promise<{ id: string }> }) {
  await connection();
  const { id: rawId } = await idPromise;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    notFound();
  }

  const { dbStatus, student } = await getStudentDetail(id);
  if (dbStatus.status !== "connected") {
    return (
      <div>
        <div className="breadcrumb">
          <Link href="/">← Students</Link>
        </div>
        <DbBanner dbStatus={dbStatus} />
      </div>
    );
  }

  if (!student) {
    notFound();
  }

  return (
    <StudentDetailClient
      student={student}
      renderedAt={new Date().toISOString()}
    />
  );
}

export default function StudentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading student…</div>}>
      <StudentDetailLoader idPromise={params} />
    </Suspense>
  );
}
