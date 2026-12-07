import { NextRequest, NextResponse } from "next/server";
import { Prisma, StudentStatus } from "@prisma/client";
import { db } from "@/lib/db/db";
import { verifyAuth } from "@/lib/auth-helper";

export const dynamic = "force-dynamic";

/**
 * GET /api/students?page=1&pageSize=50&q=kiprotich&status=ACTIVE&class=DICT18S
 * Served from the TAMS DB only — never touches the ERP.
 */
export async function GET(req: NextRequest) {
  const { user, error, status: authStatus } = await verifyAuth(req);
  if (!user) {
    return NextResponse.json({ error: error ?? "Unauthorized" }, { status: authStatus ?? 401 });
  }

  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get("page")) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get("pageSize")) || 50));
  const q = sp.get("q")?.trim();
  const status = sp.get("status")?.toUpperCase();
  const classCode = sp.get("class")?.trim();
  const includeMissing = sp.get("includeMissing") === "true";

  const where: Prisma.StudentWhereInput = {
    ...(includeMissing ? {} : { missingFromErp: false }),
    ...(status && status in StudentStatus
      ? { status: status as StudentStatus }
      : {}),
    ...(classCode ? { erpClassCode: classCode } : {}),
    ...(q
      ? {
          OR: [
            { admnNo: { contains: q } },
            { fullName: { contains: q } },
          ],
        }
      : {}),
  };

  const [total, data] = await db.$transaction([
    db.student.count({ where }),
    db.student.findMany({
      where,
      orderBy: [{ erpClassCode: "asc" }, { fullName: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        admnNo: true,
        fullName: true,
        firstName: true,
        lastName: true,
        erpClassCode: true,
        erpStatus: true,
        status: true,
        missingFromErp: true,
        lastSyncedAt: true,
      },
    }),
  ]);

  return NextResponse.json({
    data,
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
}