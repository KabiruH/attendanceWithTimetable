// app/api/classes/erp-sync/route.ts
// GET  → preview what an ERP class sync would change (nothing is written)
// POST → apply the admin's choices: { create: [{ code, department }], applyRenames: boolean }
// Admin or timetable admin only, same as creating classes in /api/classes.

import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-helper';
import { applyClassSync, buildClassSyncPreview } from '@/lib/classes/erp-class-sync';

export const runtime = 'nodejs'; // mssql needs Node
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

async function authorise(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return { res: NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 }) };
  if (user.role !== 'admin' && !user.has_timetable_admin) {
    return { res: NextResponse.json({ error: 'Admin or Timetable Admin access required' }, { status: 403 }) };
  }
  return { user };
}

export async function GET(req: NextRequest) {
  const auth = await authorise(req);
  if (!auth.user) return auth.res;

  try {
    return NextResponse.json(await buildClassSyncPreview());
  } catch (err) {
    console.error('[classes/erp-sync GET]', err);
    return NextResponse.json({ error: 'Could not read classes from the ERP. Check the ERP connection.' }, { status: 502 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorise(req);
  if (!auth.user) return auth.res;

  const body = await req.json().catch(() => null);
  const create = Array.isArray(body?.create)
    ? body.create
        .filter((c: unknown): c is { code: string; department: string } =>
          !!c && typeof (c as { code?: unknown }).code === 'string' && typeof (c as { department?: unknown }).department === 'string')
    : [];

  try {
    const result = await applyClassSync({ create, applyRenames: body?.applyRenames === true }, auth.user.name);
    return NextResponse.json(result);
  } catch (err) {
    console.error('[classes/erp-sync POST]', err);
    return NextResponse.json({ error: 'Class sync failed. Check the ERP connection and the sync log.' }, { status: 502 });
  }
}