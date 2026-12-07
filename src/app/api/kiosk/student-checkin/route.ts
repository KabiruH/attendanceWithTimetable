// app/api/kiosk/student-checkin/route.ts
// Students check in to a lesson on the kiosk, but only after the trainer has
// checked in (opened the lesson). Lessons are resolved with the same
// buildLessons() as trainer check-in, so doubles/triples and combined classes
// behave identically: one check-in per student per lesson.

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { verifyDeviceToken } from '@/lib/auth/kiosk-auth';
import {
  KIOSK_METHODS,
  type KioskMethod,
  buildLessons,
  formatEAT,
  getCurrentTerm,
  getEATClock,
  lessonTimeOn,
  toEAT,
} from '@/lib/attendance/kiosk-class-sessions';

const slotInclude = {
  classes: { select: { id: true, name: true, code: true, department: true } },
  subjects: { select: { id: true, name: true, code: true } },
  rooms: { select: { id: true, name: true } },
  lessonperiods: { select: { start_time: true, end_time: true } },
  users: { select: { id: true, name: true } },
} satisfies Prisma.timetableslotsInclude;

type Clock = ReturnType<typeof getEATClock>;

const lc = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * Resolve the whole lesson a slot belongs to, plus whether the trainer has it
 * open right now. A lesson is open when the trainer has checked in to it, has
 * not been checked out, and its scheduled end has not passed.
 */
async function resolveOpenLesson(timetable_slot_id: string, clock: Clock) {
  const term = await getCurrentTerm();
  if (!term) return { error: 'No active term', status: 400 } as const;

  const slot = await db.timetableslots.findUnique({ where: { id: timetable_slot_id } });
  if (!slot) return { error: 'Lesson not found', status: 404 } as const;
  if (slot.term_id !== term.id || slot.day_of_week !== clock.dayOfWeek || slot.status !== 'scheduled') {
    return { error: 'This lesson is not scheduled for today', status: 400 } as const;
  }
  if (slot.is_online_session) {
    return { error: 'Online lessons are not checked in on the kiosk', status: 400 } as const;
  }

  const trainerSlots = await db.timetableslots.findMany({
    where: {
      employee_id: slot.employee_id,
      term_id: term.id,
      day_of_week: clock.dayOfWeek,
      status: 'scheduled',
      is_online_session: false,
    },
    include: slotInclude,
  });
  const lesson = buildLessons(trainerSlots).find(l =>
    l.sessions.some(s => s.siblings.some(x => x.id === slot.id))
  );
  if (!lesson) return { error: 'Lesson period not found', status: 400 } as const;

  const lessonSlotIds = lesson.sessions.flatMap(s => s.siblings.map(x => x.id));
  const trainerRows = await db.classattendance.findMany({
    where: {
      trainer_id: slot.employee_id,
      date: clock.currentDate,
      timetable_slot_id: { in: lessonSlotIds },
      check_in_time: { not: null },
    },
    select: { id: true, timetable_slot_id: true, check_in_time: true, check_out_time: true },
  });

  const end = lessonTimeOn(lesson.end, clock.currentDate).getTime();
  const ended = clock.eatNow.getTime() >= end;

  /** The trainer's row for one class session of the lesson, if checked in. */
  const rowForSession = (session: (typeof lesson.sessions)[number]) => {
    const ids = session.siblings.map(x => x.id);
    return trainerRows.find(r => r.timetable_slot_id !== null && ids.includes(r.timetable_slot_id));
  };

  return { lesson, trainerRows, rowForSession, ended, endsAt: end } as const;
}

/** Why a lesson can't take student check-ins right now, or null if it can. */
function closedReason(
  row: { check_out_time: Date | null } | undefined,
  ended: boolean,
  clock: Clock
): string | null {
  if (ended) return 'This lesson has ended';
  if (!row) return 'The trainer has not opened this lesson yet';
  if (row.check_out_time && row.check_out_time.getTime() <= clock.utcNow.getTime()) {
    return 'The trainer has closed this lesson';
  }
  return null;
}

// ── GET: lesson roster — who is expected and who has checked in ──────────────
// /api/kiosk/student-checkin?timetable_slot_id=...
export async function GET(request: NextRequest) {
  try {
    const device = await verifyDeviceToken(request);
    if (!device.success) {
      return NextResponse.json({ success: false, error: device.error }, { status: 401 });
    }

    const timetable_slot_id = new URL(request.url).searchParams.get('timetable_slot_id');
    if (!timetable_slot_id) {
      return NextResponse.json({ success: false, error: 'timetable_slot_id is required' }, { status: 400 });
    }

    const clock = getEATClock();
    const resolved = await resolveOpenLesson(timetable_slot_id, clock);
    if ('error' in resolved) {
      return NextResponse.json({ success: false, error: resolved.error }, { status: resolved.status });
    }
    const { lesson, rowForSession, ended } = resolved;
    const first = lesson.sessions[0].primary;

    const sessions = lesson.sessions.map(s => {
      const row = rowForSession(s);
      return { session: s, row, reason: closedReason(row, ended, clock) };
    });

    const classCodes = lesson.sessions.map(s => s.primary.classes?.code).filter((c): c is string => !!c);
    const students = await db.student.findMany({
      where: { erpClassCode: { in: classCodes }, status: 'ACTIVE', missingFromErp: false },
      select: { id: true, admnNo: true, fullName: true, erpClassCode: true },
      orderBy: { fullName: 'asc' },
    });

    const rowIds = sessions.map(s => s.row?.id).filter((id): id is number => !!id);
    const checkIns = rowIds.length
      ? await db.studentclassattendance.findMany({
          where: { class_attendance_id: { in: rowIds } },
          select: { student_id: true, check_in_time: true },
        })
      : [];
    const checkedInAt = new Map(checkIns.map(c => [c.student_id, c.check_in_time]));

    const roster = students.map(st => {
      const at = checkedInAt.get(st.id);
      return {
        id: st.id,
        admn_no: st.admnNo,
        name: st.fullName,
        class_code: st.erpClassCode,
        checked_in: !!at,
        checked_in_at_display: at ? formatEAT(toEAT(at)) : null,
      };
    });

    const openReason = sessions.every(s => s.reason) ? sessions[0].reason : null;

    return NextResponse.json({
      success: true,
      lesson: {
        timetable_slot_id: first.id,
        subject: { name: first.subjects?.name ?? '', code: first.subjects?.code ?? '' },
        trainer: { id: first.employee_id, name: first.users?.name ?? 'Unknown trainer' },
        room: first.rooms?.name ?? null,
        classes: sessions.map(s => ({
          id: s.session.primary.classes?.id,
          name: s.session.primary.classes?.name,
          code: s.session.primary.classes?.code,
          is_open: !s.reason,
        })),
        start_time_display: formatEAT(lessonTimeOn(lesson.start, clock.currentDate)),
        end_time_display: formatEAT(lessonTimeOn(lesson.end, clock.currentDate)),
        is_open: !openReason,
        closed_reason: openReason,
      },
      students: roster,
      counts: { expected: roster.length, checked_in: roster.filter(r => r.checked_in).length },
      current_time_display: formatEAT(clock.eatNow),
    });
  } catch (error) {
    console.error('Kiosk student-checkin GET error:', error);
    return NextResponse.json({ success: false, error: 'Failed to load lesson' }, { status: 500 });
  }
}

// ── POST: check a student in ─────────────────────────────────────────────────
// Body: { timetable_slot_id, method: 'fingerprint' | 'nfc', student_id? , nfc_card_id? }
// Fingerprint: the tablet matches the print and sends student_id.
// NFC: send nfc_card_id and the server finds the student.
export async function POST(request: NextRequest) {
  try {
    const device = await verifyDeviceToken(request);
    if (!device.success) {
      return NextResponse.json({ success: false, error: device.error }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const timetable_slot_id: unknown = body?.timetable_slot_id;
    const method: unknown = body?.method;
    const studentId = Number(body?.student_id) || null;
    const nfcCardId = typeof body?.nfc_card_id === 'string' ? body.nfc_card_id.trim() : null;

    if (typeof timetable_slot_id !== 'string' || !KIOSK_METHODS.includes(method as KioskMethod)) {
      return NextResponse.json(
        { success: false, error: 'timetable_slot_id and method (fingerprint or nfc) are required' },
        { status: 400 }
      );
    }
    if (!studentId && !nfcCardId) {
      return NextResponse.json(
        { success: false, error: 'student_id or nfc_card_id is required' },
        { status: 400 }
      );
    }

    // ── Student ──────────────────────────────────────────────────────────────
    const student = await db.student.findFirst({
      where: studentId ? { id: studentId } : { nfcCardId: nfcCardId! },
      select: {
        id: true, admnNo: true, fullName: true, erpClassCode: true,
        erpStatus: true, status: true, missingFromErp: true,
      },
    });
    if (!student) {
      return NextResponse.json(
        { success: false, error: nfcCardId ? 'Card not registered to any student' : 'Student not found' },
        { status: 404 }
      );
    }
    if (student.status !== 'ACTIVE' || student.missingFromErp) {
      return NextResponse.json(
        {
          success: false,
          error: `${student.fullName} cannot check in (status: ${student.erpStatus ?? 'not active'})`,
        },
        { status: 403 }
      );
    }

    // ── Lesson must be open (trainer checked in) ─────────────────────────────
    const clock = getEATClock();
    const resolved = await resolveOpenLesson(timetable_slot_id, clock);
    if ('error' in resolved) {
      return NextResponse.json({ success: false, error: resolved.error }, { status: resolved.status });
    }
    const { lesson, rowForSession, ended } = resolved;

    const session = lesson.sessions.find(s => lc(s.primary.classes?.code) === lc(student.erpClassCode));
    if (!session) {
      const names = lesson.sessions.map(s => s.primary.classes?.name).filter(Boolean).join(', ');
      return NextResponse.json(
        { success: false, error: `${student.fullName} (${student.erpClassCode ?? 'no class'}) is not in this lesson (${names})` },
        { status: 403 }
      );
    }

    const trainerRow = rowForSession(session);
    const reason = closedReason(trainerRow, ended, clock);
    if (reason || !trainerRow) {
      return NextResponse.json({ success: false, error: reason }, { status: 400 });
    }

    const subjectName = session.primary.subjects?.name ?? 'this lesson';

    const existing = await db.studentclassattendance.findUnique({
      where: { student_id_class_attendance_id: { student_id: student.id, class_attendance_id: trainerRow.id } },
      select: { check_in_time: true },
    });
    if (existing) {
      return NextResponse.json({
        success: true,
        already_checked_in: true,
        message: `${student.fullName} is already checked in to ${subjectName} (${formatEAT(toEAT(existing.check_in_time))})`,
      });
    }

    await db.studentclassattendance.create({
      data: {
        student_id: student.id,
        class_attendance_id: trainerRow.id,
        timetable_slot_id: session.primary.id,
        class_id: session.primary.class_id,
        subject_id: session.primary.subject_id,
        date: clock.currentDate,
        check_in_time: clock.utcNow,
        check_in_method: method as KioskMethod,
        kiosk_device_id: (device as { device?: { id?: number } }).device?.id ?? null,
      },
    });

    const checkedInCount = await db.studentclassattendance.count({
      where: { class_attendance_id: trainerRow.id },
    });

    return NextResponse.json({
      success: true,
      message: `${student.fullName} checked in to ${subjectName}`,
      data: {
        student: { id: student.id, admn_no: student.admnNo, name: student.fullName },
        subject_name: subjectName,
        class_name: session.primary.classes?.name ?? null,
        check_in_time_display: formatEAT(clock.eatNow),
        checked_in_count: checkedInCount,
      },
    });
  } catch (error) {
    // Same student scanned twice at once
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ success: true, already_checked_in: true, message: 'Already checked in' });
    }
    console.error('Kiosk student-checkin POST error:', error);
    return NextResponse.json({ success: false, error: 'Student check-in failed' }, { status: 500 });
  }
}