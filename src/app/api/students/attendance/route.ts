// app/api/students/attendance/route.ts
// GET /api/students/attendance?from=2026-11-01&to=2026-11-30&department=&class_id=&student_id=&threshold=75
// Any logged-in user (trainers included) may view.

import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-helper';
import { buildStudentAttendanceReport } from '@/lib/students/attendance-report';

export const dynamic = 'force-dynamic';

const isYmd = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const MAX_DAYS = 366;

export async function GET(req: NextRequest) {
  const { user, error, status: authStatus } = await verifyAuth(req);
  if (!user) {
    return NextResponse.json({ error: error ?? 'Unauthorized' }, { status: authStatus ?? 401 });
  }

  const sp = req.nextUrl.searchParams;
  const from = sp.get('from');
  const to = sp.get('to');

  if (!isYmd(from) || !isYmd(to) || from > to) {
    return NextResponse.json({ error: 'from and to must be dates (YYYY-MM-DD), with from on or before to' }, { status: 400 });
  }
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (days > MAX_DAYS) {
    return NextResponse.json({ error: 'The period can be at most one year' }, { status: 400 });
  }

  try {
    const report = await buildStudentAttendanceReport({
      from,
      to,
      department: sp.get('department')?.trim() || null,
      classId: Number(sp.get('class_id')) || null,
      studentId: Number(sp.get('student_id')) || null,
      threshold: Math.min(100, Math.max(0, Number(sp.get('threshold')) || 75)),
    });
    return NextResponse.json(report);
  } catch (err) {
    console.error('[students/attendance]', err);
    return NextResponse.json({ error: 'Failed to build attendance report' }, { status: 500 });
  }
}