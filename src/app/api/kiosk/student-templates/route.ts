// src/app/api/kiosk/student-templates/route.ts
// GET — student fingerprint templates for a tablet's local cache, in pages.
//
//   First sync:        ?after_id=0                       every active template
//   Later syncs:       ?since=<server_time from last sync>&after_id=0
//                      only what changed: new or replaced fingers, removed fingers
//                      (is_active: false → delete locally), and students whose
//                      status changed (active: false → stop matching them)
//   Next page:         same query, after_id = next_after_id, until has_more is false
//
// Each page holds up to 500 templates (~0.7 MB), well under Vercel's response limit.

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { verifyDeviceToken } from '@/lib/auth/kiosk-auth';

export const dynamic = 'force-dynamic';

const PAGE = 500;

export async function GET(request: NextRequest) {
  try {
    const device = await verifyDeviceToken(request);
    if (!device.success) {
      return NextResponse.json({ success: false, error: device.error }, { status: 401 });
    }

    const sp = new URL(request.url).searchParams;
    const afterId = Math.max(0, Number(sp.get('after_id')) || 0);
    const sinceRaw = sp.get('since');
    const since = sinceRaw ? new Date(sinceRaw) : null;
    if (since && Number.isNaN(since.getTime())) {
      return NextResponse.json({ success: false, error: 'since must be an ISO date-time' }, { status: 400 });
    }

    // Taken BEFORE reading, so nothing changed during this sync is missed next time
    const serverTime = new Date();

    const where: Prisma.studentbiometricenrollmentsWhereInput = {
      id: { gt: afterId },
      ...(since
        ? { OR: [{ updated_at: { gt: since } }, { student: { updatedAt: { gt: since } } }] }
        : { is_active: true }), // first sync: only what's live
    };

    const rows = await db.studentbiometricenrollments.findMany({
      where,
      orderBy: { id: 'asc' },
      take: PAGE + 1,
      select: {
        id: true,
        finger_index: true,
        template: true,
        is_active: true,
        updated_at: true,
        student: {
          select: { id: true, admnNo: true, fullName: true, erpClassCode: true, status: true, missingFromErp: true, nfcCardId: true },
        },
      },
    });

    const page = rows.slice(0, PAGE);
    return NextResponse.json({
      success: true,
      data: page.map(r => ({
        enrollment_id: r.id,
        student_id: r.student.id,
        admn_no: r.student.admnNo,
        name: r.student.fullName,
        class_code: r.student.erpClassCode,
        finger_index: r.finger_index,
        template: r.is_active ? r.template : null,
        // false = delete it locally (finger removed, or student no longer active)
        is_active: r.is_active && r.student.status === 'ACTIVE' && !r.student.missingFromErp,
        nfc_card_id: r.student.nfcCardId,
        updated_at: r.updated_at.toISOString(),
      })),
      has_more: rows.length > PAGE,
      next_after_id: page.at(-1)?.id ?? afterId,
      server_time: serverTime.toISOString(),
    });
  } catch (error) {
    console.error('Kiosk student-templates GET error:', error);
    return NextResponse.json({ success: false, error: 'Failed to load student templates' }, { status: 500 });
  }
}