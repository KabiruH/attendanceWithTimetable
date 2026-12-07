import { Prisma, StudentStatus } from "@prisma/client";
import { db } from "@/lib/db/db";
import { getErpPool, sql } from "@/lib/erp";

const ERP_BATCH_SIZE = 1000; // rows per query to the ERP
const UPDATE_CHUNK = 200; // rows per Prisma transaction
const STALE_RUN_MS = 15 * 60 * 1000; // a RUNNING row older than this is treated as dead

type ErpStudentRow = {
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

type ExistingStudent = {
  admnNo: string;
  fullName: string;
  erpClassCode: string | null;
  erpStatus: string | null;
  missingFromErp: boolean;
};

export class SyncInProgressError extends Error {
  constructor() {
    super("A student sync is already running");
  }
}

export type StudentSyncResult = {
  runId: number;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  missing: number;
  durationMs: number;
};

/** ERP status strings are free text ("Hold By HOD MECHANICAL"), so match loosely. */
export function normaliseStatus(raw: string | null): StudentStatus {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "active") return StudentStatus.ACTIVE;
  if (s.startsWith("hold")) return StudentStatus.ON_HOLD;
  if (s === "attachment") return StudentStatus.ATTACHMENT;
  if (s === "deferred") return StudentStatus.DEFERRED;
  if (s === "completed") return StudentStatus.COMPLETED;
  if (s === "dropped") return StudentStatus.DROPPED;
  return StudentStatus.UNKNOWN;
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  return t.length ? t : null;
};

function mapRow(row: ErpStudentRow): MappedStudent | null {
  // Trim only: AdmnNo must stay byte-for-byte joinable back to the ERP.
  const admnNo = (row.AdmnNo ?? "").trim();
  if (!admnNo) return null;

  const fullName = clean(row.names) ?? admnNo;
  const parts = fullName.split(" ");
  const erpStatus = clean(row.StudStatus);

  return {
    admnNo,
    fullName,
    firstName: clean(row.names) ? parts[0] : null,
    lastName: parts.length > 1 ? parts[parts.length - 1] : null,
    erpClassCode: clean(row.class),
    erpStatus,
    status: normaliseStatus(erpStatus),
  };
}

// MySQL's default collation is case-insensitive, so key the lookup the same way.
const key = (admnNo: string) => admnNo.toLowerCase();

export async function syncStudentsFromErp(
  triggeredBy?: string
): Promise<StudentSyncResult> {
  const running = await db.erpSyncRun.findFirst({
    where: {
      entity: "STUDENTS",
      status: "RUNNING",
      startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) },
    },
  });
  if (running) throw new SyncInProgressError();

  const run = await db.erpSyncRun.create({
    data: { entity: "STUDENTS", triggeredBy },
  });
  const syncedAt = run.startedAt;
  const counts = { fetched: 0, created: 0, updated: 0, unchanged: 0, missing: 0 };

  try {
    const pool = await getErpPool();

    // Everything we already hold, so each ERP row is compared in memory.
    const existing = new Map<string, ExistingStudent>(
      (
        await db.student.findMany({
          select: {
            admnNo: true,
            fullName: true,
            erpClassCode: true,
            erpStatus: true,
            missingFromErp: true,
          },
        })
      ).map((s: ExistingStudent) => [key(s.admnNo), s] as const)
    );

    // Keyset paging: stable even if rows are added mid-sync, and never deep-OFFSETs.
    let lastAdmnNo = "";
    for (;;) {
      const { recordset } = await pool
        .request()
        .input("last", sql.NVarChar(100), lastAdmnNo)
        .input("size", sql.Int, ERP_BATCH_SIZE)
        .query<ErpStudentRow>(
          `SELECT TOP (@size) AdmnNo, names, class, StudStatus
             FROM dbo.Register
            WHERE AdmnNo > @last
            ORDER BY AdmnNo`
        );

      if (recordset.length === 0) break;
      counts.fetched += recordset.length;
      lastAdmnNo = recordset[recordset.length - 1].AdmnNo;

      const toCreate: Prisma.StudentCreateManyInput[] = [];
      const toUpdate: MappedStudent[] = [];
      const unchanged: string[] = [];

      for (const row of recordset) {
        const s = mapRow(row);
        if (!s) continue;
        const prev = existing.get(key(s.admnNo));

        if (!prev) {
          toCreate.push({ ...s, lastSyncedAt: syncedAt });
          existing.set(key(s.admnNo), {
            admnNo: s.admnNo,
            fullName: s.fullName,
            erpClassCode: s.erpClassCode,
            erpStatus: s.erpStatus,
            missingFromErp: false,
          }); // guards duplicate AdmnNos
        } else if (
          prev.fullName !== s.fullName ||
          prev.erpClassCode !== s.erpClassCode ||
          prev.erpStatus !== s.erpStatus ||
          prev.missingFromErp
        ) {
          toUpdate.push(s);
        } else {
          unchanged.push(prev.admnNo);
        }
      }

      if (toCreate.length) {
        const { count } = await db.student.createMany({
          data: toCreate,
          skipDuplicates: true,
        });
        counts.created += count;
      }

      for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK) {
        const chunk = toUpdate.slice(i, i + UPDATE_CHUNK);
        await db.$transaction(
          chunk.map((s) =>
            db.student.update({
              where: { admnNo: s.admnNo },
              data: { ...s, missingFromErp: false, lastSyncedAt: syncedAt },
            })
          )
        );
        counts.updated += chunk.length;
      }

      if (unchanged.length) {
        await db.student.updateMany({
          where: { admnNo: { in: unchanged } },
          data: { lastSyncedAt: syncedAt },
        });
        counts.unchanged += unchanged.length;
      }
    }

    // Only flag missing students after a sync that actually returned data;
    // an empty result usually means a wrong DB, not that everyone left.
    if (counts.fetched > 0) {
      const { count } = await db.student.updateMany({
        where: { lastSyncedAt: { lt: syncedAt }, missingFromErp: false },
        data: { missingFromErp: true },
      });
      counts.missing = count;
    }

    const finishedAt = new Date();
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: { ...counts, status: "SUCCESS", finishedAt },
    });

    return {
      runId: run.id,
      ...counts,
      durationMs: finishedAt.getTime() - syncedAt.getTime(),
    };
  } catch (err) {
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: {
        ...counts,
        status: "FAILED",
        finishedAt: new Date(),
        error: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}