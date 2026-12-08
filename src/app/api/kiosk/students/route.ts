// src/app/api/kiosk/students/route.ts
// GET — students for the kiosk's Students screen. Any registered tablet may list
// them (enrolling is admin-only, in ./enroll).
//   ?q=        name or admission number
//   ?class=    ERP class code, e.g. DICT21J
//   ?enrolled= all | none | partial | full   (0, 1 or 2 fingers)
//   ?page=1&pageSize=50

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { verifyDeviceToken } from '@/lib/auth/kiosk-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const device = await verifyDeviceToken(request);
    if (!device.success) {
      return NextResponse.json({ success: false, error: device.error }, { status: 401 });
    }

    const sp = new URL(request.url).searchParams;
    const q = sp.get('q')?.trim() || '';
    const classCode = sp.get('class')?.trim() || '';
    const enrolled = sp.get('enrolled') || 'all';
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize')) || 50));

    const activeFinger = { is_active: true };
    const where: Prisma.StudentWhereInput = {
      status: 'ACTIVE',
      missingFromErp: false,
      ...(classCode ? { erpClassCode: classCode } : {}),
      ...(q ? { OR: [{ fullName: { contains: q } }, { admnNo: { contains: q } }] } : {}),
      ...(enrolled === 'none' ? { biometrics: { none: activeFinger } } : {}),
      ...(enrolled === 'full' ? { AND: [{ biometrics: { some: { ...activeFinger, finger_index: 1 } } }, { biometrics: { some: { ...activeFinger, finger_index: 2 } } }] } : {}),
      ...(enrolled === 'partial'
        ? { biometrics: { some: activeFinger }, NOT: { AND: [{ biometrics: { some: { ...activeFinger, finger_index: 1 } } }, { biometrics: { some: { ...activeFinger, finger_index: 2 } } }] } }
        : {}),
    };

    const [total, students] = await db.$transaction([
      db.student.count({ where }),
      db.student.findMany({
        where,
        orderBy: [{ erpClassCode: 'asc' }, { fullName: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          admnNo: true,
          fullName: true,
          erpClassCode: true,
          nfcCardId: true,
          biometrics: { where: activeFinger, select: { finger_index: true, enrolled_at: true } },
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: students.map(s => ({
        id: s.id,
        admn_no: s.admnNo,
        name: s.fullName,
        class_code: s.erpClassCode,
        has_card: !!s.nfcCardId,
        fingers: s.biometrics.map(b => b.finger_index).sort(), // [], [1], [2] or [1, 2]
        enrolled_at: s.biometrics.map(b => b.enrolled_at).sort().at(-1) ?? null,
      })),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    });
  } catch (error) {
    console.error('Kiosk students GET error:', error);
    return NextResponse.json({ success: false, error: 'Failed to load students' }, { status: 500 });
  }
}