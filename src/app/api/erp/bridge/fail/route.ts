// src/app/api/erp/bridge/fail/route.ts
// POST { runId?, error, triggeredBy, stage?: 'students' | 'classes' } — the bridge reports a sync it couldn't finish,
// e.g. the ERP database was unreachable. Admins then see a plain warning in TAMS.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { clearSyncRequest } from '@/lib/sync/erp-auto-sync';
import { failSync } from '@/lib/students/sync';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const error = typeof body?.error === 'string' && body.error ? body.error : 'Unknown error on the school server';
  const triggeredBy = typeof body?.triggeredBy === 'string' ? body.triggeredBy.slice(0, 100) : 'Bridge';

  const entity = body?.stage === 'classes' ? 'CLASSES' : 'STUDENTS';
  await failSync(entity === 'STUDENTS' ? Number(body?.runId) || null : null, error, triggeredBy, entity);
  await clearSyncRequest(); // the "Sync now" click has had its answer
  return NextResponse.json({ ok: true });
}