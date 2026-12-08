// src/lib/sync/erp-run.ts
// Records each ERP sync step in ErpSyncRun, so the ERP Sync page can show
// what happened and when, and failures are visible to admins.

import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/db';

export type SyncEntity = 'TERMS' | 'DEPARTMENTS' | 'SUBJECTS' | 'STAFF' | 'STUDENTS' | 'CLASSES' | 'TRAINERS';

type Outcome<T> = { details: T; created?: number; updated?: number; unchanged?: number; missing?: number };

export async function withSyncRun<T>(
  entity: SyncEntity,
  triggeredBy: string,
  fetched: number,
  work: () => Promise<Outcome<T>>
): Promise<T> {
  const run = await db.erpSyncRun.create({ data: { entity, triggeredBy, fetched } });
  try {
    const r = await work();
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: {
        status: 'SUCCESS',
        finishedAt: new Date(),
        created: r.created ?? 0,
        updated: r.updated ?? 0,
        unchanged: r.unchanged ?? 0,
        missing: r.missing ?? 0,
        details: r.details as unknown as Prisma.InputJsonValue,
      },
    });
    return r.details;
  } catch (err) {
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', finishedAt: new Date(), error: (err instanceof Error ? err.message : String(err)).slice(0, 2000) },
    });
    throw err;
  }
}

/** Collapse spaces and case, for matching names across the two systems. */
export const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === (b ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export const cleanText = (s: unknown, max: number): string | null => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : s == null ? '' : String(s).trim();
  return t ? t.slice(0, max) : null;
};