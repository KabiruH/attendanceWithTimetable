// src/app/api/erp/bridge/subjects/route.ts
// POST { rows: [...], triggeredBy } from the school's bridge: the ERP subject list; subjects TAMS doesn't have are created.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { withSyncRun } from '@/lib/sync/erp-run';
import { stageSubjects, type ErpSubjectRow } from '@/lib/sync/erp-subjects';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isRow = (r: unknown): r is ErpSubjectRow =>
  !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).Code === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > 50000) return NextResponse.json({ error: 'Too many rows' }, { status: 413 });
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  try {
    const details = await withSyncRun('SUBJECTS', triggeredBy, rows.length, async () => {
      const r = await stageSubjects(rows.filter(isRow));
      return { details: r, created: r.created, unchanged: r.matchedInTams };
    });
    return NextResponse.json(details);
  } catch (err) {
    console.error('[erp/bridge/subjects]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'SUBJECTS sync failed' }, { status: 500 });
  }
}