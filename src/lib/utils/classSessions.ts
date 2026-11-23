// lib/utils/classSessions.ts

// "Consecutive" means NEXT IN THE PERIOD LIST, whatever the gap between them:
// a double that runs across tea or lunch (e.g. 08:00–10:00 then 10:30–12:30)
// is still ONE session — one check-in, one absence, checkout at its end.

/** Lesson times are wall-clock digits stored in UTC fields — read with getUTC*. */
export function minutesOfDay(stored: Date): number {
  return stored.getUTCHours() * 60 + stored.getUTCMinutes();
}

// Fallback only, when a caller can't supply the period list: periods closer
// than this count as back-to-back
export const CONTIGUOUS_GAP_MINUTES = 5;

/** Anything with a lesson period start time — pass the ACTIVE lesson periods */
export interface PeriodLike {
  start_time: Date;
}

export interface SessionSlot {
  id: string;
  class_id: number;
  subject_id: number;
  employee_id: number;
  lessonperiods?: { start_time: Date; end_time: Date } | null;
}

const startOf = (s: SessionSlot) =>
  s.lessonperiods ? minutesOfDay(s.lessonperiods.start_time) : 0;


export function groupIntoSessions<T extends SessionSlot>(
  slots: T[],
  periods?: PeriodLike[] | null
): Array<{ primary: T; siblings: T[] }> {
  // Position of each period start in the day's period sequence
  const order = periods && periods.length > 0
    ? Array.from(new Set(periods.map(p => minutesOfDay(p.start_time)))).sort((a, b) => a - b)
    : null;

  const isNextPeriod = (prev: T, slot: T): boolean => {
    if (!prev.lessonperiods || !slot.lessonperiods) return false;
    if (order) {
      const i = order.indexOf(minutesOfDay(prev.lessonperiods.start_time));
      const j = order.indexOf(minutesOfDay(slot.lessonperiods.start_time));
      if (i >= 0 && j >= 0) return j === i + 1; // next period, however long the break
    }
    const gap = minutesOfDay(slot.lessonperiods.start_time) - minutesOfDay(prev.lessonperiods.end_time);
    return gap >= 0 && gap <= CONTIGUOUS_GAP_MINUTES;
  };

  const buckets = new Map<string, T[]>();

  slots.forEach(slot => {
    const key = `${slot.employee_id}-${slot.class_id}-${slot.subject_id}`;
    buckets.set(key, [...(buckets.get(key) ?? []), slot]);
  });

  const sessions: Array<{ primary: T; siblings: T[] }> = [];

  buckets.forEach(bucket => {
    const sorted = [...bucket].sort((a, b) => startOf(a) - startOf(b));

    let run: T[] = [];
    sorted.forEach(slot => {
      const prev = run[run.length - 1];

      if (prev && !isNextPeriod(prev, slot)) {
        sessions.push({ primary: run[0], siblings: run });
        run = [];
      }
      run.push(slot);
    });
    if (run.length > 0) sessions.push({ primary: run[0], siblings: run });
  });

  // Chronological order across all sessions
  return sessions.sort((a, b) => startOf(a.primary) - startOf(b.primary));
}

// ─────────────────────────────────────────────────────────────────────────────
// Combined classes
//
// A combined lesson is one trainer teaching several classes together. It is
// stored as one slot PER CLASS in the same period (they share session_group_id).
// A trainer can only be in one room at a time, so every session of the same
// trainer starting in the same period is ONE teaching session: one check-in
// marks every class, one check-out closes every class.
// ─────────────────────────────────────────────────────────────────────────────

export interface CombinedSession<T extends SessionSlot> {
  /** First slot of the first class — where the schedule card is anchored */
  primary: T;
  /** One session (single/double/triple) per class taught together */
  members: Array<{ primary: T; siblings: T[] }>;
  /** Every slot of every class in the combined session */
  slotIds: string[];
  /** Last period across all classes (they normally end together) */
  lastPeriod: NonNullable<T['lessonperiods']> | null;
}

/**
 * Group the day's slots into teaching sessions: doubles/triples first (per
 * class, via groupIntoSessions), then classes the same trainer starts in the
 * same period are merged. A class that is not combined is a group of one.
 */
export function groupIntoCombinedSessions<T extends SessionSlot>(
  slots: T[],
  periods?: PeriodLike[] | null
): CombinedSession<T>[] {
  const groups = new Map<string, Array<{ primary: T; siblings: T[] }>>();

  groupIntoSessions(slots, periods).forEach(session => {
    const p = session.primary;
    const key = p.lessonperiods
      ? `${p.employee_id}-${minutesOfDay(p.lessonperiods.start_time)}`
      : `${p.employee_id}-slot-${p.id}`; // no period: never merge
    groups.set(key, [...(groups.get(key) ?? []), session]);
  });

  const endOf = (s: T) => (s.lessonperiods ? minutesOfDay(s.lessonperiods.end_time) : -1);

  return Array.from(groups.values())
    .map(members => {
      const sorted = [...members].sort((a, b) => a.primary.class_id - b.primary.class_id);
      const lastSlots = sorted.map(m => m.siblings[m.siblings.length - 1]);
      const latest = lastSlots.reduce((a, b) => (endOf(b) > endOf(a) ? b : a));
      return {
        primary: sorted[0].primary,
        members: sorted,
        slotIds: sorted.flatMap(m => m.siblings.map(s => s.id)),
        lastPeriod: (latest.lessonperiods ?? null) as NonNullable<T['lessonperiods']> | null,
      };
    })
    .sort((a, b) => startOf(a.primary) - startOf(b.primary));
}

export interface SessionInfo {
  primaryId: string;
  slotIds: string[];
  startMin: number | null; // minutes of day, Nairobi wall clock
  endMin: number | null;   // end of the LAST period of the session
}

/** Slot id → the session it belongs to (every slot of a double maps to the same info). */
export function buildSessionIndex<T extends SessionSlot>(
  slots: T[],
  periods?: PeriodLike[] | null
): Map<string, SessionInfo> {
  const index = new Map<string, SessionInfo>();

  groupIntoSessions(slots, periods).forEach(({ primary, siblings }) => {
    const last = siblings[siblings.length - 1];
    const info: SessionInfo = {
      primaryId: primary.id,
      slotIds: siblings.map(s => s.id),
      startMin: primary.lessonperiods ? minutesOfDay(primary.lessonperiods.start_time) : null,
      endMin: last.lessonperiods ? minutesOfDay(last.lessonperiods.end_time) : null,
    };
    siblings.forEach(s => index.set(s.id, info));
  });

  return index;
}

const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // Kenya is UTC+3, no daylight saving

/**
 * Real instant for a Nairobi wall-clock time on a given attendance date.
 * `date` is a @db.Date value (the Nairobi calendar day, stored as UTC midnight).
 */
export function eatWallClockToInstant(date: Date, minutesOfDayEAT: number): Date {
  const midnightUTC = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return new Date(midnightUTC + minutesOfDayEAT * 60_000 - EAT_OFFSET_MS);
}

/** Nairobi calendar date as a Date suitable for @db.Date columns. */
export function eatToday(now: Date = new Date()): Date {
  return new Date(new Date(now.getTime() + EAT_OFFSET_MS).toISOString().split('T')[0]);
}