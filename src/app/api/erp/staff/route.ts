// src/app/api/erp/staff/route.ts
// GET  → ERP staff vs TAMS users: in ERP only, in TAMS only, and differences
// POST → an admin action: add, addAll, link, update, deactivate, autoAdd
// Admins only.

import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-helper';
import { applyStaffAction, getStaffReview, type StaffAction } from '@/lib/sync/erp-staff';

export const dynamic = 'force-dynamic';

async function adminOnly(req: NextRequest) {
  const { user, error, status } = await verifyAuth(req);
  if (!user) return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: status ?? 401 });
  if (user.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
  return null;
}

export async function GET(req: NextRequest) {
  const denied = await adminOnly(req);
  if (denied) return denied;
  return NextResponse.json(await getStaffReview());
}

function parseAction(b: Record<string, unknown> | null): StaffAction | null {
  if (!b) return null;
  const empNo = typeof b.empNo === 'string' ? b.empNo : '';
  switch (b.action) {
    case 'addAll': return { action: 'addAll' };
    case 'autoAdd': return typeof b.value === 'boolean' ? { action: 'autoAdd', value: b.value } : null;
    case 'add': return empNo ? { action: 'add', empNo } : null;
    case 'deactivate': return empNo ? { action: 'deactivate', empNo } : null;
    case 'link': return empNo && Number(b.userId) ? { action: 'link', empNo, userId: Number(b.userId) } : null;
    case 'update':
      return empNo && (b.field === 'name' || b.field === 'department') ? { action: 'update', empNo, field: b.field } : null;
    default: return null;
  }
}

export async function POST(req: NextRequest) {
  const denied = await adminOnly(req);
  if (denied) return denied;

  const action = parseAction(await req.json().catch(() => null));
  if (!action) return NextResponse.json({ error: 'Invalid action' }, { status: 400 });

  try {
    return NextResponse.json(await applyStaffAction(action));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Action failed' }, { status: 400 });
  }
}