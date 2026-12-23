import { connection } from "next/server";
import { Suspense } from "react";
import SessionsClient from "@/components/SessionsClient";
import { getSessionsList } from "@/lib/data";

interface SessionsPageProps {
  searchParams: Promise<{ classId?: string; datetime?: string }>;
}

async function SessionsLoader({
  searchParams,
}: {
  searchParams: Promise<{ classId?: string; datetime?: string }>;
}) {
  await connection();
  const [data, params] = await Promise.all([getSessionsList(), searchParams]);

  return (
    <SessionsClient
      dbStatus={data.dbStatus}
      initialSessions={data.sessions}
      classes={data.classes}
      students={data.students}
      initialClassId={params.classId}
      initialDateTime={params.datetime}
    />
  );
}

export default function SessionsPage({ searchParams }: SessionsPageProps) {
  return (
    <Suspense fallback={<div className="fallback-card">Loading sessions…</div>}>
      <SessionsLoader searchParams={searchParams} />
    </Suspense>
  );
}
