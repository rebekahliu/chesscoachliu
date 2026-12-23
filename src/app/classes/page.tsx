import { connection } from "next/server";
import { Suspense } from "react";
import ClassesClient from "@/components/ClassesClient";
import { getClassesWithEnrollment } from "@/lib/data";

async function ClassesLoader() {
  await connection();
  const data = await getClassesWithEnrollment();

  return (
    <ClassesClient dbStatus={data.dbStatus} initialClasses={data.classes} />
  );
}

export default function ClassesPage() {
  return (
    <Suspense fallback={<div className="fallback-card">Loading classes…</div>}>
      <ClassesLoader />
    </Suspense>
  );
}
