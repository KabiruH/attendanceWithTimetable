// src/app/api/erp/bridge/classes/route.ts
// POST { rows: [{ ID, names, programme, ClassStatus, ProgDepartment }], triggeredBy }
// Stores the ERP's classes, then creates the new ones it safely can
// (active students + a matching department) and applies ERP name changes.
// Anything it can't place is listed for an admin on the Students page.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { autoApplyClasses } from '@/lib/sync/erp-auto-sync';
import { saveStagedClasses, type ErpClassRow } from '@/lib/classes/erp-class-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_ROWS = 20000;

const isRow = (r: unknown): r is ErpClassRow =>
  !!r && typeof r === 'object' && typeof (r as { ID?: unknown }).ID === 'string';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rows: unknown[] = Array.isArray(body?.rows) ? body.rows : [];
  if (rows.length > MAX_ROWS) {
    return NextResponse.json({ error: `At most ${MAX_ROWS} classes` }, { status: 413 });
  }
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  try {
    const stored = await saveStagedClasses(rows.filter(isRow));
    const result = await autoApplyClasses(triggeredBy);
    return NextResponse.json({ stored, ...result });
  } catch (err) {
    console.error('[erp/bridge/classes]', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Class sync failed' }, { status: 500 });
  }
}