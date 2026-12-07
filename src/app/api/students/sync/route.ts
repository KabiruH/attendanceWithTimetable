import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db/db";
import { verifyAuth } from "@/lib/auth-helper";
import { SyncInProgressError, syncStudentsFromErp } from "@/lib/students/sync";

export const runtime = "nodejs"; // mssql needs Node, not Edge
export const dynamic = "force-dynamic";
export const maxDuration = 300; // first sync of ~16k students takes a while

/** POST /api/students/sync — pull students from the ERP into TAMS. */
export async function POST(req: NextRequest) {
  const { user, error, status: authStatus } = await verifyAuth(req);
  if (!user) {
    return NextResponse.json({ error: error ?? "Unauthorized" }, { status: authStatus ?? 401 });
  }
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Only admins can sync students" }, { status: 403 });
  }

  try {
    const result = await syncStudentsFromErp(String(user.id));
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof SyncInProgressError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error("[students/sync]", err);
    return NextResponse.json(
      { error: "Sync failed. Check the ERP connection and the sync log." },
      { status: 502 }
    );
  }
}

/** GET /api/students/sync — last few sync runs, for the dashboard. */
export async function GET(req: NextRequest) {
  const { user, error, status: authStatus } = await verifyAuth(req);
  if (!user) {
    return NextResponse.json({ error: error ?? "Unauthorized" }, { status: authStatus ?? 401 });
  }
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const runs = await db.erpSyncRun.findMany({
    where: { entity: "STUDENTS" },
    orderBy: { startedAt: "desc" },
    take: 10,
  });
  return NextResponse.json({ runs });
}