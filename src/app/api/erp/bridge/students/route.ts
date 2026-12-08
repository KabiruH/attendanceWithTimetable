// src/app/api/erp/bridge/students/route.ts
// POST — students from the school's bridge, in three steps:
//   { action: 'start', triggeredBy }          → { runId }
//   { action: 'batch', runId, rows: [...] }   → counts for this batch (≤ 2,000 rows)
//   { action: 'finish', runId, total }        → final counts for the run

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { clearSyncRequest } from '@/lib/sync/erp-auto-sync';
import {
  SyncInProgressError,
  applyStudentBatch,
  finishStudentRun,
  startStudentRun,
  type ErpStudentRow,
} from '@/lib/students/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_ROWS = 2000;

const isRow = (r: unknown): r is ErpStudentRow =>
  !!r && typeof r === 'object' && typeof (r as { AdmnNo?: unknown }).AdmnNo === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const action = body?.action;

  try {
    if (action === 'start') {
      const triggeredBy = typeof body.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';
      const run = await startStudentRun(triggeredBy);
      await clearSyncRequest(); // a click during this run will queue the next one
      return NextResponse.json({ runId: run.id });
    }

    const runId = Number(body?.runId);
    if (!runId) return NextResponse.json({ error: 'runId is required' }, { status: 400 });

    if (action === 'batch') {
      const rows: unknown[] = Array.isArray(body.rows) ? body.rows : [];
      if (rows.length > MAX_ROWS) {
        return NextResponse.json({ error: `At most ${MAX_ROWS} rows per batch` }, { status: 413 });
      }
      return NextResponse.json(await applyStudentBatch(runId, rows.filter(isRow)));
    }

    if (action === 'finish') {
      const run = await finishStudentRun(runId, Number(body.total) || 0);
      return NextResponse.json({
        fetched: run.fetched,
        created: run.created,
        updated: run.updated,
        unchanged: run.unchanged,
        missing: run.missing,
      });
    }

    return NextResponse.json({ error: 'action must be start, batch or finish' }, { status: 400 });
  } catch (err) {
    if (err instanceof SyncInProgressError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error('[erp/bridge/students]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Student sync failed' }, { status: 500 });
  }
}