// lib/utils/classAbsences.ts

import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';
import { groupIntoCombinedSessions, minutesOfDay } from '@/lib/utils/classSessions';

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // Kenya is UTC+3, no daylight saving

// Runs at most once a minute per server instance, and concurrent callers share
// the run in progress — many routes and devices call this.
const ABSENCE_MIN_INTERVAL_MS = 60_000;
let lastAbsenceRun = 0;
let absenceRunInFlight: Promise<void> | null = null;

export function markMissedClassesAsAbsent(): Promise<void> {
  if (absenceRunInFlight) return absenceRunInFlight;
  if (Date.now() - lastAbsenceRun < ABSENCE_MIN_INTERVAL_MS) return Promise.resolve();

  lastAbsenceRun = Date.now();
  absenceRunInFlight = runMarkMissedClassesAsAbsent().finally(() => {
    absenceRunInFlight = null;
  });
  return absenceRunInFlight;
}

async function runMarkMissedClassesAsAbsent() {
  try {
    // Nairobi wall clock (read with getUTC*), calendar date and weekday
    const eatNow = new Date(Date.now() + EAT_OFFSET_MS);
    const currentDate = new Date(eatNow.toISOString().split('T')[0]);
    const dayOfWeek = eatNow.getUTCDay();
    const nowMinutes = eatNow.getUTCHours() * 60 + eatNow.getUTCMinutes();

    const now = new Date();
    const activeTerm = await db.terms.findFirst({
      where: {
        is_active: true,
        start_date: { lte: now },
        end_date: { gte: now }
      },
      orderBy: { start_date: 'desc' }
    });
    if (!activeTerm) return;

    const [todaySlots, periods] = await Promise.all([
      db.timetableslots.findMany({
        where: {
          term_id: activeTerm.id,
          day_of_week: dayOfWeek,
          status: 'scheduled'
        },
        include: {
          lessonperiods: { select: { start_time: true, end_time: true } }
        }
      }),
      db.lessonperiods.findMany({
        where: { is_active: true },
        select: { start_time: true }
      })
    ]);

    // Teaching sessions (combined classes merged) that have ENDED
    const closedSessions = groupIntoCombinedSessions(todaySlots, periods).filter(
      ({ lastPeriod }) => !!lastPeriod && nowMinutes >= minutesOfDay(lastPeriod.end_time)
    );
    if (closedSessions.length === 0) return;

    // ONE query for every attendance row already recorded against these slots
    const slotIds = closedSessions.flatMap(({ slotIds }) => slotIds);
    const existing = await db.classattendance.findMany({
      where: { date: currentDate, timetable_slot_id: { in: slotIds } }
    });

    type Row = (typeof existing)[number];
    type Member = (typeof closedSessions)[number]['members'][number];

    const rowFor = (member: Member): Row | undefined => {
      const rows = existing.filter(r => member.siblings.some(sib => sib.id === r.timetable_slot_id));
      return rows.find(r => r.check_in_time) ?? rows[0];
    };

    // The trainer's check-in, copied onto classes of the same combined session
    const mirrorOf = (attended: Row) => ({
      check_in_time: attended.check_in_time,
      check_out_time: attended.check_out_time,
      status: attended.status,
      auto_checkout: attended.auto_checkout,
      location_verified: attended.location_verified,
      is_online_attendance: attended.is_online_attendance,
      check_in_latitude: attended.check_in_latitude,
      check_in_longitude: attended.check_in_longitude,
      check_out_latitude: attended.check_out_latitude,
      check_out_longitude: attended.check_out_longitude,
      work_attendance_id: attended.work_attendance_id
    });

    const toCreate: Prisma.classattendanceCreateManyInput[] = [];
    const toUpgrade: Array<{ id: number; data: ReturnType<typeof mirrorOf> }> = [];

    for (const session of closedSessions) {
      const rows = session.members.map(rowFor);
      const attended = rows.find(r => r?.check_in_time);

      session.members.forEach((member, i) => {
        const row = rows[i];
        const { primary } = member;

        if (!row) {
          toCreate.push({
            trainer_id: primary.employee_id,
            class_id: primary.class_id,
            date: currentDate,
            timetable_slot_id: primary.id,
            ...(attended
              ? mirrorOf(attended)
              : {
                  status: 'Absent',
                  location_verified: false,
                  is_online_attendance: primary.is_online_session || false,
                  check_in_time: null,
                  check_out_time: null,
                  work_attendance_id: null
                })
          });
        } else if (attended && !row.check_in_time && row.status === 'Absent') {
          toUpgrade.push({ id: row.id, data: mirrorOf(attended) });
        }
      });
    }

    // ONE insert; skipDuplicates covers a race with another server instance
    if (toCreate.length > 0) {
      await db.classattendance.createMany({ data: toCreate, skipDuplicates: true });
    }
    if (toUpgrade.length > 0) {
      await db.$transaction(
        toUpgrade.map(({ id, data }) => db.classattendance.update({ where: { id }, data }))
      );
    }
  } catch (error) {
    console.error('❌ Error marking absences:', error);
  }
}