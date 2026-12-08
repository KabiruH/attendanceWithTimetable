// src/app/api/erp/bridge/terms/route.ts
// POST { rows: [{ ID, type, names, starts, ends }], triggeredBy }
// The bridge sends the ERP's Term table; TAMS links or creates the previous,
// current and next terms, and records what it did for the admin report.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/db';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { syncTermsFromErp, type ErpTermRow } from '@/lib/sync/erp-terms';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isRow = (r: unknown): r is ErpTermRow =>
  !!r && typeof r === 'object' && typeof (r as { names?: unknown }).names === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > 5000) return NextResponse.json({ error: 'Too many terms' }, { status: 413 });
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  const run = await db.erpSyncRun.create({ data: { entity: 'TERMS', triggeredBy } });
  try {
    const result = await syncTermsFromErp(rows.filter(isRow));
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: {
        status: 'SUCCESS',
        finishedAt: new Date(),
        fetched: rows.length,
        created: result.items.filter(i => i.action === 'created').length,
        updated: result.items.filter(i => i.action === 'linked').length,
        unchanged: result.items.filter(i => i.action === 'already linked').length,
        details: result,
      },
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', finishedAt: new Date(), error: message.slice(0, 2000) },
    });
    console.error('[erp/bridge/terms]', err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}