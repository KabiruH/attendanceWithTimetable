// src/app/api/erp/bridge/staff/route.ts
// POST { rows: [...], triggeredBy } from the school's bridge: ERP staff, linked to TAMS users by national ID.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { withSyncRun } from '@/lib/sync/erp-run';
import { syncStaff, type ErpStaffRow } from '@/lib/sync/erp-staff';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isRow = (r: unknown): r is ErpStaffRow =>
  !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).EmpNo === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > 20000) return NextResponse.json({ error: 'Too many rows' }, { status: 413 });
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  try {
    const details = await withSyncRun('STAFF', triggeredBy, rows.length, async () => {
      const r = await syncStaff(rows.filter(isRow));
      return { details: r, created: r.added, updated: r.linked };
    });
    return NextResponse.json(details);
  } catch (err) {
    console.error('[erp/bridge/staff]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'STAFF sync failed' }, { status: 500 });
  }
}