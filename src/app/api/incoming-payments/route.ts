import { connection, NextResponse } from "next/server";
import { ensureDatabaseConfigured } from "@/lib/api-utils";
import { getPendingIncomingPaymentsData } from "@/lib/data";

export async function GET() {
  await connection();
  const unconfigured = ensureDatabaseConfigured();
  if (unconfigured) return unconfigured;

  const data = await getPendingIncomingPaymentsData();
  return NextResponse.json(data, { status: 200 });
}
