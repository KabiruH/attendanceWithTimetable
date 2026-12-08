// src/app/api/kiosk/students/enroll/route.ts
// Admin-only (device token + admin session, as for staff enrolment).
//
// POST   { student_id, finger_index: 1 | 2, template: <base64>, nfc_card_id?: string }
//        Saves or replaces one finger. The tablet has already checked the finger is
//        unique (it matches against every enrolled student and staff member before
//        calling this). nfc_card_id optionally registers the student's card too.
// POST   { student_id, nfc_card_id }            card only, no finger
// DELETE ?student_id=…&finger_index=1|2          removes one finger
//        (kept as inactive so tablets drop it at their next sync)

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { verifyKioskAdmin } from '@/lib/auth/kiosk-auth';

export const dynamic = 'force-dynamic';

const MAX_TEMPLATE_BYTES = 16_384;
const isBase64 = (s: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length % 4 === 0;

/** Ids from the admin check, whatever shape verifyKioskAdmin returns them in. */
function ids(auth: unknown) {
  const a = auth as { user?: { id?: number }; admin?: { id?: number }; device?: { id?: number } };
  return { adminId: a.user?.id ?? a.admin?.id ?? null, deviceId: a.device?.id ?? null };
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyKioskAdmin(request);
    if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: 401 });

    const body = await request.json().catch(() => null);
    const studentId = Number(body?.student_id);
    const fingerIndex = body?.finger_index == null ? null : Number(body.finger_index);
    const template = typeof body?.template === 'string' ? body.template.trim() : null;
    const nfcCardId = typeof body?.nfc_card_id === 'string' && body.nfc_card_id.trim() ? body.nfc_card_id.trim() : null; // as the tablet reads it, same as staff cards

    if (!studentId) return NextResponse.json({ success: false, error: 'student_id is required' }, { status: 400 });
    if (fingerIndex === null && !nfcCardId) {
      return NextResponse.json({ success: false, error: 'Send a fingerprint (finger_index + template) or an nfc_card_id' }, { status: 400 });
    }
    if (fingerIndex !== null) {
      if (fingerIndex !== 1 && fingerIndex !== 2) {
        return NextResponse.json({ success: false, error: 'finger_index must be 1 or 2 (two fingers at most)' }, { status: 400 });
      }
      if (!template || !isBase64(template) || (template.length * 3) / 4 > MAX_TEMPLATE_BYTES) {
        return NextResponse.json({ success: false, error: 'template must be base64 fingerprint data' }, { status: 400 });
      }
    }

    const student = await db.student.findUnique({
      where: { id: studentId },
      select: { id: true, fullName: true, admnNo: true, missingFromErp: true, status: true },
    });
    if (!student) return NextResponse.json({ success: false, error: 'Student not found' }, { status: 404 });
    if (student.missingFromErp) {
      return NextResponse.json({ success: false, error: `${student.fullName} is no longer in the ERP` }, { status: 409 });
    }

    // A card belongs to one person: not another student, not a staff member
    if (nfcCardId) {
      const [otherStudent, staff] = await Promise.all([
        db.student.findFirst({ where: { nfcCardId, NOT: { id: studentId } }, select: { fullName: true, admnNo: true } }),
        db.users.findFirst({ where: { nfc_card_id: nfcCardId }, select: { name: true } }),
      ]);
      if (otherStudent || staff) {
        return NextResponse.json(
          { success: false, error: `This card is already registered to ${otherStudent ? `${otherStudent.fullName} (${otherStudent.admnNo})` : `${staff!.name} (staff)`}` },
          { status: 409 }
        );
      }
    }

    const { adminId, deviceId } = ids(auth);

    const saved = await db.$transaction(async tx => {
      let enrollment = null;
      if (fingerIndex !== null) {
        enrollment = await tx.studentbiometricenrollments.upsert({
          where: { student_id_finger_index: { student_id: studentId, finger_index: fingerIndex } },
          create: { student_id: studentId, finger_index: fingerIndex, template: template!, enrolled_by: adminId, kiosk_device_id: deviceId },
          update: { template: template!, is_active: true, enrolled_by: adminId, kiosk_device_id: deviceId, enrolled_at: new Date() },
          select: { id: true, finger_index: true, updated_at: true },
        });
      }
      if (nfcCardId) {
        await tx.student.update({ where: { id: studentId }, data: { nfcCardId } });
      }
      const fingers = await tx.studentbiometricenrollments.findMany({
        where: { student_id: studentId, is_active: true },
        select: { finger_index: true },
      });
      return { enrollment, fingers: fingers.map(f => f.finger_index).sort() };
    });

    const what = [
      fingerIndex !== null ? `finger ${fingerIndex}` : null,
      nfcCardId ? 'card' : null,
    ].filter(Boolean).join(' and ');

    return NextResponse.json({
      success: true,
      message: `${student.fullName}: ${what} saved`,
      data: {
        student: { id: student.id, admn_no: student.admnNo, name: student.fullName },
        enrollment_id: saved.enrollment?.id ?? null,
        fingers: saved.fingers,
        has_card: !!nfcCardId || undefined,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ success: false, error: 'This card is already registered to someone else' }, { status: 409 });
    }
    console.error('Kiosk student enroll POST error:', error);
    return NextResponse.json({ success: false, error: 'Enrolment failed' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await verifyKioskAdmin(request);
    if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: 401 });

    const sp = new URL(request.url).searchParams;
    const studentId = Number(sp.get('student_id'));
    const fingerIndex = Number(sp.get('finger_index'));
    if (!studentId || (fingerIndex !== 1 && fingerIndex !== 2)) {
      return NextResponse.json({ success: false, error: 'student_id and finger_index (1 or 2) are required' }, { status: 400 });
    }

    const { count } = await db.studentbiometricenrollments.updateMany({
      where: { student_id: studentId, finger_index: fingerIndex, is_active: true },
      data: { is_active: false },
    });
    if (!count) return NextResponse.json({ success: false, error: 'That finger is not enrolled' }, { status: 404 });

    return NextResponse.json({ success: true, message: `Finger ${fingerIndex} removed` });
  } catch (error) {
    console.error('Kiosk student enroll DELETE error:', error);
    return NextResponse.json({ success: false, error: 'Could not remove the finger' }, { status: 500 });
  }
}