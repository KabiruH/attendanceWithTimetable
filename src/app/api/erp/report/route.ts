// src/app/api/erp/report/route.ts
// GET — the latest run of each ERP sync step, for the ERP Sync page.
// Admins and timetable admins.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/db';
import { verifyAuth } from '@/lib/auth-helper';

export const dynamic = 'force-dynamic';

const ENTITIES = ['TERMS', 'DEPARTMENTS', 'SUBJECTS', 'STAFF', 'CLASSES', 'STUDENTS', 'TRAINERS'] as const;

export async function GET(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 });
  if (user.role !== 'admin' && !user.has_timetable_admin) {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  const runs = await Promise.all(
    ENTITIES.map(entity =>
      db.erpSyncRun.findFirst({ where: { entity, status: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' } })
    )
  );

  return NextResponse.json(
    Object.fromEntries(
      ENTITIES.map((entity, i) => {
        const r = runs[i];
        return [
          entity,
          r
            ? {
                ok: r.status === 'SUCCESS',
                at: (r.finishedAt ?? r.startedAt).toISOString(),
                error: r.error,
                counts: { fetched: r.fetched, created: r.created, updated: r.updated, unchanged: r.unchanged, missing: r.missing },
                details: r.details,
              }
            : null,
        ];
      })
    )
  );
}