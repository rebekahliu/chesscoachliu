import { connection, NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/data";

export async function GET() {
  await connection();
  const payload = await checkDatabaseHealth();
  return NextResponse.json(payload, { status: 200 });
}
