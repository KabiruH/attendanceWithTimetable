// src/app/api/erp/bridge/trainers/route.ts
// POST { rows: [...], triggeredBy } from the school's bridge: ERP trainer assignments for the linked terms, merged into TAMS.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { withSyncRun } from '@/lib/sync/erp-run';
import { syncTrainerAssignments, type ErpTrainerRow } from '@/lib/sync/erp-trainers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isRow = (r: unknown): r is ErpTrainerRow =>
  !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).EmpNo === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > 50000) return NextResponse.json({ error: 'Too many rows' }, { status: 413 });
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  try {
    const details = await withSyncRun('TRAINERS', triggeredBy, rows.length, async () => {
      const r = await syncTrainerAssignments(rows.filter(isRow));
      return { details: r, created: r.added, unchanged: r.alreadyInTams, missing: r.unplaced.reduce((n, u) => n + u.count, 0) };
    });
    return NextResponse.json(details);
  } catch (err) {
    console.error('[erp/bridge/trainers]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'TRAINERS sync failed' }, { status: 500 });
  }
}