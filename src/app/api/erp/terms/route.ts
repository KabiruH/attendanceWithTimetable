// src/app/api/erp/terms/route.ts
// GET — the last ERP terms sync, for the report on the Terms page.
// Admins and timetable admins only.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/db';
import { verifyAuth } from '@/lib/auth-helper';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 });
  if (user.role !== 'admin' && !user.has_timetable_admin) {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  const last = await db.erpSyncRun.findFirst({
    where: { entity: 'TERMS' },
    orderBy: { startedAt: 'desc' },
  });

  return NextResponse.json({
    run: last
      ? {
          status: last.status,
          at: (last.finishedAt ?? last.startedAt).toISOString(),
          error: last.error,
        }
      : null,
    report: last?.status === 'SUCCESS' ? last.details : null,
  });
}