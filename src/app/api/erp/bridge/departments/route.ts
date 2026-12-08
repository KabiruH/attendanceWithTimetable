// src/app/api/erp/bridge/departments/route.ts
// POST { rows: [...], triggeredBy } from the school's bridge: ERP departments, matched to TAMS departments by name.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { withSyncRun } from '@/lib/sync/erp-run';
import { syncDepartments, type ErpDepartmentRow } from '@/lib/sync/erp-departments';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isRow = (r: unknown): r is ErpDepartmentRow =>
  !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).names === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > 5000) return NextResponse.json({ error: 'Too many rows' }, { status: 413 });
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  try {
    const details = await withSyncRun('DEPARTMENTS', triggeredBy, rows.length, async () => {
      const r = await syncDepartments(rows.filter(isRow));
      return { details: r, created: r.created.length, updated: r.linked.length, unchanged: r.unchanged };
    });
    return NextResponse.json(details);
  } catch (err) {
    console.error('[erp/bridge/departments]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'DEPARTMENTS sync failed' }, { status: 500 });
  }
}