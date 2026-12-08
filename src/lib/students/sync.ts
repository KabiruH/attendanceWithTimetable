// src/lib/students/sync.ts
// Students arrive from the school's bridge in batches:
//   start  → opens a sync run
//   batch  → up to ~1,000 rows of dbo.Register (AdmnNo, names, class, StudStatus)
//   finish → flags students the ERP no longer has, closes the run
// The run's startedAt stamps every student seen, so "missing" is simply
// "not stamped by this run".

import { Prisma, StudentStatus } from '@prisma/client';
import { db } from '@/lib/db/db';

const UPDATE_CHUNK = 200;
const STALE_RUN_MS = 15 * 60 * 1000;

export type ErpStudentRow = {
  AdmnNo: string;
  names: string | null;
  class: string | null;
  StudStatus: string | null;
};

type MappedStudent = {
  admnNo: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  erpClassCode: string | null;
  erpStatus: string | null;
  status: StudentStatus;
};

export class SyncInProgressError extends Error {
  constructor() {
    super('A student sync is already running');
  }
}

/** ERP status strings are free text ("Hold By HOD MECHANICAL"), so match loosely. */
export function normaliseStatus(raw: string | null): StudentStatus {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'active') return StudentStatus.ACTIVE;
  if (s.startsWith('hold')) return StudentStatus.ON_HOLD;
  if (s === 'attachment') return StudentStatus.ATTACHMENT;
  if (s === 'deferred') return StudentStatus.DEFERRED;
  if (s === 'completed') return StudentStatus.COMPLETED;
  if (s === 'dropped') return StudentStatus.DROPPED;
  return StudentStatus.UNKNOWN;
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim();
  return t.length ? t : null;
};

function mapRow(row: ErpStudentRow): MappedStudent | null {
  // Trim only: AdmnNo must stay joinable back to the ERP.
  const admnNo = (row.AdmnNo ?? '').trim();
  if (!admnNo) return null;

  const fullName = clean(row.names) ?? admnNo;
  const parts = fullName.split(' ');
  const erpStatus = clean(row.StudStatus);

  return {
    admnNo: admnNo.slice(0, 100),
    fullName: fullName.slice(0, 200),
    firstName: clean(row.names) ? parts[0].slice(0, 100) : null,
    lastName: parts.length > 1 ? parts[parts.length - 1].slice(0, 100) : null,
    erpClassCode: clean(row.class)?.slice(0, 100) ?? null,
    erpStatus: erpStatus?.slice(0, 200) ?? null,
    status: normaliseStatus(erpStatus),
  };
}

// MySQL's default collation is case-insensitive, so key lookups the same way.
const key = (admnNo: string) => admnNo.toLowerCase();

async function activeRun(runId: number) {
  const run = await db.erpSyncRun.findUnique({ where: { id: runId } });
  if (!run || run.entity !== 'STUDENTS' || run.status !== 'RUNNING') {
    throw new Error('This sync run is no longer active');
  }
  return run;
}

export async function startStudentRun(triggeredBy: string) {
  const running = await db.erpSyncRun.findFirst({
    where: { status: 'RUNNING', startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) } },
  });
  if (running) throw new SyncInProgressError();
  return db.erpSyncRun.create({ data: { entity: 'STUDENTS', triggeredBy } });
}

export async function applyStudentBatch(runId: number, rows: ErpStudentRow[]) {
  const run = await activeRun(runId);
  const syncedAt = run.startedAt;

  // Map and de-duplicate within the batch
  const byKey = new Map<string, MappedStudent>();
  for (const r of rows) {
    const m = mapRow(r);
    if (m) byKey.set(key(m.admnNo), m);
  }
  const mapped = Array.from(byKey.values());
  if (!mapped.length) return { created: 0, updated: 0, unchanged: 0 };

  const existing = new Map(
    (
      await db.student.findMany({
        where: { admnNo: { in: mapped.map(m => m.admnNo) } },
        select: { admnNo: true, fullName: true, erpClassCode: true, erpStatus: true, missingFromErp: true },
      })
    ).map(s => [key(s.admnNo), s])
  );

  const toCreate: Prisma.StudentCreateManyInput[] = [];
  const toUpdate: MappedStudent[] = [];
  const unchanged: string[] = [];

  for (const s of mapped) {
    const prev = existing.get(key(s.admnNo));
    if (!prev) toCreate.push({ ...s, lastSyncedAt: syncedAt });
    else if (
      prev.fullName !== s.fullName ||
      prev.erpClassCode !== s.erpClassCode ||
      prev.erpStatus !== s.erpStatus ||
      prev.missingFromErp
    ) toUpdate.push(s);
    else unchanged.push(prev.admnNo);
  }

  let created = 0;
  if (toCreate.length) {
    created = (await db.student.createMany({ data: toCreate, skipDuplicates: true })).count;
  }

  for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK) {
    const chunk = toUpdate.slice(i, i + UPDATE_CHUNK);
    await db.$transaction(
      chunk.map(s =>
        db.student.update({
          where: { admnNo: s.admnNo },
          data: { ...s, missingFromErp: false, lastSyncedAt: syncedAt },
        })
      )
    );
  }

  if (unchanged.length) {
    await db.student.updateMany({ where: { admnNo: { in: unchanged } }, data: { lastSyncedAt: syncedAt } });
  }

  await db.erpSyncRun.update({
    where: { id: runId },
    data: {
      fetched: { increment: rows.length },
      created: { increment: created },
      updated: { increment: toUpdate.length },
      unchanged: { increment: unchanged.length },
    },
  });

  return { created, updated: toUpdate.length, unchanged: unchanged.length };
}

export async function finishStudentRun(runId: number, totalSent: number) {
  const run = await activeRun(runId);

  // Only flag missing students after a sync that actually sent data;
  // zero rows usually means a wrong database, not that everyone left.
  let missing = 0;
  if (totalSent > 0) {
    missing = (
      await db.student.updateMany({
        where: { lastSyncedAt: { lt: run.startedAt }, missingFromErp: false },
        data: { missingFromErp: true },
      })
    ).count;
  }

  return db.erpSyncRun.update({
    where: { id: runId },
    data: { status: 'SUCCESS', finishedAt: new Date(), missing },
  });
}

/** Record a failed sync, either an open run or one that never got to start. */
export async function failSync(
  runId: number | null,
  error: string,
  triggeredBy: string,
  entity: 'STUDENTS' | 'CLASSES' | 'TERMS' | 'DEPARTMENTS' | 'SUBJECTS' | 'STAFF' | 'TRAINERS' = 'STUDENTS'
) {
  const message = error.slice(0, 2000);
  if (runId) {
    await db.erpSyncRun.updateMany({
      where: { id: runId, status: 'RUNNING' },
      data: { status: 'FAILED', finishedAt: new Date(), error: message },
    });
  } else {
    await db.erpSyncRun.create({
      data: { entity, triggeredBy, status: 'FAILED', finishedAt: new Date(), error: message },
    });
  }
}