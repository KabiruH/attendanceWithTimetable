// src/lib/sync/erp-auto-sync.ts
// When the school's bridge should sync, and what the dashboard shows about it.
//
// The bridge checks in every couple of minutes. It is told to sync when:
//   • an admin pressed "Sync now" after the last sync started, or
//   • it is past ERP_SYNC_HOUR (default 12, Nairobi time) and there has been
//     no successful sync yet today.
// After a failure it waits 30 minutes before the scheduled retry, so a
// broken ERP connection isn't hammered every two minutes.

import { db } from '@/lib/db/db';
import { isBridgeConfigured } from '@/lib/sync/bridge-auth';
import { applyClassSync, buildClassSyncPreview } from '@/lib/classes/erp-class-sync';

const SYNC_HOUR = Number(process.env.ERP_SYNC_HOUR ?? 12);
const RUNNING_MS = 15 * 60_000;
const RETRY_AFTER_FAIL_MS = 30 * 60_000;
const OFFLINE_AFTER_MS = 10 * 60_000; // bridge polls every 2 minutes

const EAT_MS = 3 * 3_600_000;
const eatDate = (d: Date) => new Date(d.getTime() + EAT_MS).toISOString().slice(0, 10);
const eatHour = (d: Date) => new Date(d.getTime() + EAT_MS).getUTCHours();

type NeedsDepartment = { code: string; name: string; activeStudents: number }[];

export function getBridgeState() {
  return db.erpBridgeState.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}

export async function recordHeartbeat(info: { hostname?: string; version?: string; institution?: string }) {
  await db.erpBridgeState.upsert({
    where: { id: 1 },
    create: { id: 1, lastSeenAt: new Date(), ...trimInfo(info) },
    update: { lastSeenAt: new Date(), ...trimInfo(info) },
  });
}

function trimInfo(info: { hostname?: string; version?: string; institution?: string }) {
  return {
    ...(info.hostname ? { hostname: info.hostname.slice(0, 100) } : {}),
    ...(info.version ? { version: info.version.slice(0, 20) } : {}),
    ...(info.institution ? { institution: info.institution.slice(0, 200) } : {}),
  };
}

export async function requestSync(requestedBy: string) {
  await db.erpBridgeState.upsert({
    where: { id: 1 },
    create: { id: 1, syncRequestedAt: new Date(), requestedBy },
    update: { syncRequestedAt: new Date(), requestedBy },
  });
}

export async function clearSyncRequest() {
  await db.erpBridgeState.updateMany({ where: { id: 1 }, data: { syncRequestedAt: null, requestedBy: null } });
}

/** Asked by the bridge on every check-in. */
export async function isSyncDue(now = new Date()): Promise<{ due: boolean; reason: string; triggeredBy: string }> {
  const [state, running, lastAttempt, lastSuccess] = await Promise.all([
    getBridgeState(),
    db.erpSyncRun.findFirst({ where: { status: 'RUNNING', startedAt: { gt: new Date(now.getTime() - RUNNING_MS) } } }),
    db.erpSyncRun.findFirst({ where: { entity: 'STUDENTS' }, orderBy: { startedAt: 'desc' } }),
    db.erpSyncRun.findFirst({ where: { entity: 'STUDENTS', status: 'SUCCESS' }, orderBy: { startedAt: 'desc' } }),
  ]);

  if (running) return { due: false, reason: 'running', triggeredBy: '' };

  if (state.syncRequestedAt && (!lastAttempt || lastAttempt.startedAt < state.syncRequestedAt)) {
    return { due: true, reason: 'requested', triggeredBy: state.requestedBy ?? 'Sync now' };
  }

  if (lastAttempt?.status === 'FAILED' && now.getTime() - lastAttempt.startedAt.getTime() < RETRY_AFTER_FAIL_MS) {
    return { due: false, reason: 'waiting_after_failure', triggeredBy: '' };
  }

  const doneToday = !!lastSuccess && eatDate(lastSuccess.startedAt) === eatDate(now);
  if (eatHour(now) >= SYNC_HOUR && !doneToday) {
    return { due: true, reason: 'scheduled', triggeredBy: 'Daily sync' };
  }

  return { due: false, reason: 'up_to_date', triggeredBy: '' };
}

/** After classes arrive: create the ones we safely can, list the rest for an admin. */
export async function autoApplyClasses(triggeredBy: string) {
  const preview = await buildClassSyncPreview();
  const auto = preview.create
    .filter(c => c.activeStudents > 0 && c.suggestedDepartment)
    .map(c => ({ code: c.code, department: c.suggestedDepartment! }));
  return applyClassSync({ create: auto, applyRenames: true }, triggeredBy);
}

export type ErpSyncStatus = {
  configured: boolean;
  bridge: { online: boolean; lastSeenAt: string | null; institution: string | null };
  running: boolean;
  pendingRequestAt: string | null;
  lastSuccessAt: string | null;
  lastAttempt: { at: string; ok: boolean; error: string | null } | null;
  needsDepartment: NeedsDepartment;
  syncHour: number;
};

export async function getErpSyncStatus(): Promise<ErpSyncStatus> {
  const [state, running, lastAttempt, lastSuccess, lastClasses] = await Promise.all([
    getBridgeState(),
    db.erpSyncRun.findFirst({ where: { status: 'RUNNING', startedAt: { gt: new Date(Date.now() - RUNNING_MS) } } }),
    db.erpSyncRun.findFirst({ where: { entity: 'STUDENTS', status: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' } }),
    db.erpSyncRun.findFirst({ where: { entity: 'STUDENTS', status: 'SUCCESS' }, orderBy: { startedAt: 'desc' } }),
    db.erpSyncRun.findFirst({ where: { entity: 'CLASSES', status: 'SUCCESS' }, orderBy: { startedAt: 'desc' } }),
  ]);

  const details = (lastClasses?.details ?? null) as { needsDepartment?: NeedsDepartment } | null;
  const lastSeen = state.lastSeenAt;

  return {
    configured: isBridgeConfigured(),
    bridge: {
      online: !!lastSeen && Date.now() - lastSeen.getTime() < OFFLINE_AFTER_MS,
      lastSeenAt: lastSeen?.toISOString() ?? null,
      institution: state.institution ?? null,
    },
    running: !!running,
    pendingRequestAt: state.syncRequestedAt?.toISOString() ?? null,
    lastSuccessAt: (lastSuccess?.finishedAt ?? lastSuccess?.startedAt)?.toISOString() ?? null,
    lastAttempt: lastAttempt
      ? {
          at: (lastAttempt.finishedAt ?? lastAttempt.startedAt).toISOString(),
          ok: lastAttempt.status === 'SUCCESS',
          error: lastAttempt.error,
        }
      : null,
    needsDepartment: details?.needsDepartment ?? [],
    syncHour: SYNC_HOUR,
  };
}