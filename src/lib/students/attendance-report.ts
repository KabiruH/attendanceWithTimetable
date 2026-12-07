// lib/students/attendance-report.ts
// Student class attendance measured against the timetable.
//
// For every timetabled lesson a student's class had in the period:
//   attended  = trainer opened it AND the student checked in
//   missed    = trainer opened it, student did not check in
//   not held  = trainer never opened it (student could not check in)
// rate = attended / scheduled
//
// Lessons are grouped with the same buildLessons() the kiosk uses, so a
// double/triple counts once. Online lessons are excluded (no kiosk check-in).
// Holidays from terms.holidays are skipped; future dates are never counted.

import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { buildLessons, formatEAT, getEATClock, lessonTimeOn, toEAT } from '@/lib/attendance/kiosk-class-sessions';

const slotInclude = {
  classes: { select: { id: true, name: true, code: true, department: true } },
  subjects: { select: { id: true, name: true, code: true } },
  rooms: { select: { id: true, name: true } },
  lessonperiods: { select: { start_time: true, end_time: true } },
  users: { select: { id: true, name: true } },
} satisfies Prisma.timetableslotsInclude;

export type ReportFilters = {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  department?: string | null;
  classId?: number | null;
  studentId?: number | null;
  threshold?: number; // % below which a student is flagged
};

export type Counts = {
  scheduled: number;
  held: number;
  attended: number;
  missed: number;
  notHeld: number;
  rate: number | null; // attended / scheduled, %
};

export type ReportLevel = 'institution' | 'department' | 'class' | 'student';

export type ReportRow =
  | ({ kind: 'department'; department: string; classes: number; students: number; belowThreshold: number } & Counts)
  | ({ kind: 'class'; classId: number; className: string; classCode: string; department: string; students: number; belowThreshold: number } & Counts)
  | ({ kind: 'student'; studentId: number; admnNo: string; name: string; classCode: string | null } & Counts)
  | {
      kind: 'lesson';
      date: string;
      start: string;
      subject: string;
      trainer: string;
      status: 'Attended' | 'Missed' | 'Not held';
      checkedInAt: string | null;
    };

type ScheduledSession = {
  date: string;
  classId: number;
  slotIds: string[];
  subject: string;
  trainer: string;
  start: string;
  heldRowId: number | null;
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return ymd(x);
};
const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const lc = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/** terms.holidays is free-form JSON: accept "YYYY-MM-DD" strings or {date} / {start_date,end_date} objects. */
function parseHolidays(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const h of raw) {
    if (typeof h === 'string') {
      if (isYmd(h.slice(0, 10))) out.add(h.slice(0, 10));
      continue;
    }
    if (h && typeof h === 'object') {
      const o = h as Record<string, unknown>;
      const start = String(o.date ?? o.start_date ?? o.start ?? '').slice(0, 10);
      let end = String(o.end_date ?? o.end ?? start).slice(0, 10);
      if (!isYmd(start)) continue;
      if (!isYmd(end) || end < start) end = start;
      for (let d = start; d <= end; d = addDays(d, 1)) out.add(d);
    }
  }
  return out;
}

const emptyCounts = (): Counts => ({ scheduled: 0, held: 0, attended: 0, missed: 0, notHeld: 0, rate: null });

function addTo(target: Counts, c: Counts) {
  target.scheduled += c.scheduled;
  target.held += c.held;
  target.attended += c.attended;
}

function finish(c: Counts): Counts {
  c.missed = c.held - c.attended;
  c.notHeld = c.scheduled - c.held;
  c.rate = c.scheduled ? Math.round((c.attended / c.scheduled) * 1000) / 10 : null;
  return c;
}

export async function buildStudentAttendanceReport(f: ReportFilters) {
  const clock = getEATClock();
  const threshold = f.threshold ?? 75;
  const from = f.from;
  const to = f.to > clock.dateString ? clock.dateString : f.to; // never count the future

  // ── Options for the filter bar ──────────────────────────────────────────────
  const allClasses = await db.classes.findMany({
    where: { is_active: true },
    select: { id: true, name: true, code: true, department: true },
    orderBy: [{ department: 'asc' }, { name: 'asc' }],
  });
  const options = {
    departments: Array.from(new Set(allClasses.map(c => c.department))).sort(),
    classes: allClasses,
  };

  // ── Scope ───────────────────────────────────────────────────────────────────
  const student = f.studentId
    ? await db.student.findUnique({
        where: { id: f.studentId },
        select: { id: true, admnNo: true, fullName: true, erpClassCode: true },
      })
    : null;

  let level: ReportLevel = 'institution';
  let targetClasses = allClasses;
  if (f.studentId) {
    level = 'student';
    targetClasses = student ? allClasses.filter(c => lc(c.code) === lc(student.erpClassCode)) : [];
  } else if (f.classId) {
    level = 'class';
    targetClasses = allClasses.filter(c => c.id === f.classId);
  } else if (f.department) {
    level = 'department';
    targetClasses = allClasses.filter(c => c.department === f.department);
  }

  const classByCode = new Map(targetClasses.map(c => [lc(c.code), c]));
  const classIds = targetClasses.map(c => c.id);

  const students = student
    ? [student]
    : classIds.length
      ? await db.student.findMany({
          where: {
            erpClassCode: { in: targetClasses.map(c => c.code) },
            status: 'ACTIVE',
            missingFromErp: false,
          },
          select: { id: true, admnNo: true, fullName: true, erpClassCode: true },
          orderBy: { fullName: 'asc' },
        })
      : [];

  // Active students whose ERP class has no matching TAMS class (mapping gaps)
  const unmatchedStudents =
    level === 'institution'
      ? (await db.student.count({ where: { status: 'ACTIVE', missingFromErp: false } })) - students.length
      : 0;

  // ── Scheduled lessons in the period ─────────────────────────────────────────
  const sessions: ScheduledSession[] = [];

  if (classIds.length && isYmd(from) && isYmd(to) && from <= to) {
    const terms = await db.terms.findMany({
      where: { start_date: { lte: new Date(to) }, end_date: { gte: new Date(from) } },
      select: { id: true, start_date: true, end_date: true, holidays: true },
    });

    for (const term of terms) {
      const slots = await db.timetableslots.findMany({
        where: { term_id: term.id, class_id: { in: classIds }, status: 'scheduled', is_online_session: false },
        include: slotInclude,
      });

      const slotsByDay = new Map<number, typeof slots>();
      for (const s of slots) {
        const list = slotsByDay.get(s.day_of_week) ?? [];
        list.push(s);
        slotsByDay.set(s.day_of_week, list);
      }
      const lessonsByDay = new Map(
        Array.from(slotsByDay.entries()).map(([day, list]) => [day, buildLessons(list)])
      );

      const holidays = parseHolidays(term.holidays);
      const start = from > ymd(term.start_date) ? from : ymd(term.start_date);
      const end = to < ymd(term.end_date) ? to : ymd(term.end_date);

      for (let d = start; d <= end; d = addDays(d, 1)) {
        if (holidays.has(d)) continue;
        const date = new Date(`${d}T00:00:00Z`);
        for (const lesson of lessonsByDay.get(date.getUTCDay()) ?? []) {
          for (const s of lesson.sessions) {
            sessions.push({
              date: d,
              classId: s.primary.class_id,
              slotIds: s.siblings.map(x => x.id),
              subject: s.primary.subjects?.name ?? '',
              trainer: s.primary.users?.name ?? '',
              start: formatEAT(lessonTimeOn(lesson.start, date)),
              heldRowId: null,
            });
          }
        }
      }
    }
  }

  // ── Held: trainer checked in ────────────────────────────────────────────────
  if (sessions.length) {
    const heldRows = await db.classattendance.findMany({
      where: {
        date: { gte: new Date(from), lte: new Date(to) },
        class_id: { in: classIds },
        check_in_time: { not: null },
        timetable_slot_id: { not: null },
      },
      select: { id: true, date: true, timetable_slot_id: true },
    });
    const heldByKey = new Map(heldRows.map(r => [`${ymd(r.date)}|${r.timetable_slot_id}`, r.id]));
    for (const s of sessions) {
      for (const id of s.slotIds) {
        const rowId = heldByKey.get(`${s.date}|${id}`);
        if (rowId) {
          s.heldRowId = rowId;
          break;
        }
      }
    }
  }

  // ── Attended: student checked in ────────────────────────────────────────────
  const studentIds = students.map(s => s.id);
  const checkIns = studentIds.length
    ? await db.studentclassattendance.findMany({
        where: {
          date: { gte: new Date(from), lte: new Date(to) },
          ...(level === 'institution' ? {} : { student_id: { in: studentIds } }),
        },
        select: { student_id: true, class_attendance_id: true, check_in_time: true },
      })
    : [];
  const checkedIn = new Map(checkIns.map(c => [`${c.student_id}|${c.class_attendance_id}`, c.check_in_time]));

  const sessionsByClass = new Map<number, ScheduledSession[]>();
  for (const s of sessions) {
    const list = sessionsByClass.get(s.classId) ?? [];
    list.push(s);
    sessionsByClass.set(s.classId, list);
  }

  // ── Per-student counts ──────────────────────────────────────────────────────
  const perStudent = students.map(st => {
    const cls = classByCode.get(lc(st.erpClassCode));
    const own = cls ? sessionsByClass.get(cls.id) ?? [] : [];
    const c = emptyCounts();
    for (const s of own) {
      c.scheduled++;
      if (s.heldRowId) {
        c.held++;
        if (checkedIn.has(`${st.id}|${s.heldRowId}`)) c.attended++;
      }
    }
    return { student: st, cls, counts: finish(c) };
  });

  const summary = emptyCounts();
  for (const p of perStudent) addTo(summary, p.counts);
  finish(summary);
  const belowThreshold = (list: typeof perStudent) =>
    list.filter(p => p.counts.rate !== null && p.counts.rate < threshold).length;

  // ── Rows for the current level ──────────────────────────────────────────────
  let rows: ReportRow[] = [];

  if (level === 'student' && student) {
    const own = perStudent[0]?.cls ? sessionsByClass.get(perStudent[0].cls.id) ?? [] : [];
    rows = own
      .map((s): ReportRow => {
        const at = s.heldRowId ? checkedIn.get(`${student.id}|${s.heldRowId}`) : undefined;
        return {
          kind: 'lesson',
          date: s.date,
          start: s.start,
          subject: s.subject,
          trainer: s.trainer,
          status: !s.heldRowId ? 'Not held' : at ? 'Attended' : 'Missed',
          checkedInAt: at ? formatEAT(toEAT(at)) : null,
        };
      })
      .sort((a, b) =>
        a.kind === 'lesson' && b.kind === 'lesson'
          ? a.date.localeCompare(b.date) || a.start.localeCompare(b.start)
          : 0
      );
  } else if (level === 'class') {
    rows = perStudent.map(p => ({
      kind: 'student',
      studentId: p.student.id,
      admnNo: p.student.admnNo,
      name: p.student.fullName,
      classCode: p.student.erpClassCode,
      ...p.counts,
    }));
  } else if (level === 'department') {
    rows = targetClasses.map(cls => {
      const members = perStudent.filter(p => p.cls?.id === cls.id);
      const c = emptyCounts();
      members.forEach(m => addTo(c, m.counts));
      return {
        kind: 'class',
        classId: cls.id,
        className: cls.name,
        classCode: cls.code,
        department: cls.department,
        students: members.length,
        belowThreshold: belowThreshold(members),
        ...finish(c),
      };
    });
  } else {
    rows = options.departments.map(dep => {
      const members = perStudent.filter(p => p.cls?.department === dep);
      const c = emptyCounts();
      members.forEach(m => addTo(c, m.counts));
      return {
        kind: 'department',
        department: dep,
        classes: targetClasses.filter(x => x.department === dep).length,
        students: members.length,
        belowThreshold: belowThreshold(members),
        ...finish(c),
      };
    });
  }

  return {
    level,
    period: { from, to },
    threshold,
    student: student ? { id: student.id, admnNo: student.admnNo, name: student.fullName, classCode: student.erpClassCode } : null,
    summary: {
      ...summary,
      students: students.length,
      belowThreshold: belowThreshold(perStudent),
      unmatchedStudents: Math.max(0, unmatchedStudents),
    },
    rows,
    options,
  };
}