// src/app/api/erp/bridge/poll/route.ts
// GET — the school's bridge checks in every couple of minutes.
// Records that it is alive and tells it whether to sync now.

import { NextRequest, NextResponse } from 'next/server';
import { rejectUnlessBridge } from '@/lib/sync/bridge-auth';
import { isSyncDue, recordHeartbeat } from '@/lib/sync/erp-auto-sync';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const denied = rejectUnlessBridge(req);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  await recordHeartbeat({
    hostname: sp.get('hostname') ?? undefined,
    version: sp.get('version') ?? undefined,
    institution: sp.get('institution') ?? undefined,
  });

  const { due, reason, triggeredBy } = await isSyncDue();
  return NextResponse.json({ sync: due, reason, triggeredBy });
}