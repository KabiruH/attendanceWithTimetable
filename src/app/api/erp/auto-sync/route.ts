// src/app/api/erp/auto-sync/route.ts
// GET  → ERP sync status for the dashboard (any logged-in user)
// POST → "Sync now": asks the school's bridge to sync at its next check-in
//        (admins and timetable admins)

import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-helper';
import { getErpSyncStatus, requestSync } from '@/lib/sync/erp-auto-sync';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 });

  const s = await getErpSyncStatus();
  // Only admins see technical error text and the classes waiting for a department
  const isAdmin = user.role === 'admin' || !!user.has_timetable_admin;
  return NextResponse.json({
    ...s,
    lastAttempt: s.lastAttempt && !isAdmin ? { ...s.lastAttempt, error: null } : s.lastAttempt,
    needsDepartment: isAdmin ? s.needsDepartment : [],
  });
}

export async function POST(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 });
  if (user.role !== 'admin' && !user.has_timetable_admin) {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  }

  await requestSync(user.name);
  return NextResponse.json({ requested: true });
}