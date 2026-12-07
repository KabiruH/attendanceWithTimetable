// lib/classes/erp-class-sync.ts
// Match ERP classes (dbo.Class) to TAMS classes by code.
//   ERP Class.ID        → classes.code (trimmed, uppercased — same as /api/classes)
//   ERP Class.names     → classes.name
//   ERP Class.programme → classes.description
//   ERP Programme.department → classes.department (matched to TAMS departments)
// Only ERP classes with ClassStatus = 'Active' are offered for creation.
// TAMS classes are never deleted or deactivated here: they carry timetable data.

import { db } from '@/lib/db/db';
import { getErpPool } from '@/lib/erp';

type ErpClassRow = {
  ID: string;
  names: string | null;
  programme: string | null;
  ClassStatus: string | null;
  ProgDepartment: string | null;
};

export type NewClassCandidate = {
  code: string;
  name: string;
  programme: string | null;
  erpDepartment: string | null;
  suggestedDepartment: string | null; // TAMS value, or null if no match
  activeStudents: number;
};

export type ClassSyncPreview = {
  create: NewClassCandidate[];
  rename: { id: number; code: string; from: string; to: string }[];
  unchanged: number;
  notActiveInErp: { id: number; code: string; name: string; erpStatus: string }[];
  notInErp: { id: number; code: string; name: string }[];
  departments: string[]; // values to choose from in the preview
};

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const norm = (s: string | null | undefined) => clean(s).toLowerCase();

async function fetchErpClasses(): Promise<ErpClassRow[]> {
  const pool = await getErpPool();
  // Class.programme may hold the programme's ID, Code or name; prefer ID, then Code.
  // CASTs avoid conversion errors if Programme.ID is numeric.
  const { recordset } = await pool.request().query<ErpClassRow>(`
    SELECT c.ID, c.names, c.programme, c.ClassStatus, p.department AS ProgDepartment
    FROM dbo.Class c
    OUTER APPLY (
      SELECT TOP 1 p.department
      FROM dbo.Programme p
      WHERE CAST(p.ID AS nvarchar(100)) = c.programme
         OR CAST(p.Code AS nvarchar(100)) = c.programme
         OR p.names = c.programme
      ORDER BY CASE
        WHEN CAST(p.ID AS nvarchar(100)) = c.programme THEN 0
        WHEN CAST(p.Code AS nvarchar(100)) = c.programme THEN 1
        ELSE 2 END
    ) p
  `);
  return recordset;
}

/**
 * TAMS stores classes.department as free text. Work out whether existing
 * classes use department names or codes, and match ERP values to that.
 */
async function departmentMatcher() {
  const [departments, used] = await Promise.all([
    db.departments.findMany({ where: { is_active: true }, select: { name: true, code: true } }),
    db.classes.findMany({ select: { department: true }, distinct: ['department'] }),
  ]);

  const usedValues = used.map(u => u.department).filter(Boolean);
  const codeHits = usedValues.filter(v => departments.some(d => norm(d.code) === norm(v))).length;
  const nameHits = usedValues.filter(v => departments.some(d => norm(d.name) === norm(v))).length;
  const useCodes = codeHits > nameHits;

  const lookup = new Map<string, string>();
  for (const d of departments) {
    const value = useCodes ? d.code : d.name;
    lookup.set(norm(d.name), value);
    lookup.set(norm(d.code), value);
  }
  for (const v of usedValues) lookup.set(norm(v), v); // values already in use

  const options = Array.from(
    new Set([...departments.map(d => (useCodes ? d.code : d.name)), ...usedValues])
  ).sort((a, b) => a.localeCompare(b));

  return {
    options,
    match: (erpValue: string | null) => (erpValue ? lookup.get(norm(erpValue)) ?? null : null),
  };
}

export async function buildClassSyncPreview(): Promise<ClassSyncPreview> {
  const [erpRows, tamsClasses, dept, studentCounts] = await Promise.all([
    fetchErpClasses(),
    db.classes.findMany({ select: { id: true, code: true, name: true, is_active: true } }),
    departmentMatcher(),
    db.student.groupBy({
      by: ['erpClassCode'],
      where: { status: 'ACTIVE', missingFromErp: false },
      _count: { _all: true },
    }),
  ]);

  const activeByCode = new Map(
    studentCounts.map(s => [clean(s.erpClassCode).toUpperCase(), s._count._all])
  );
  const tamsByCode = new Map(tamsClasses.map(c => [c.code.toUpperCase(), c]));
  const erpByCode = new Map(erpRows.map(r => [clean(r.ID).toUpperCase(), r]));

  const create: NewClassCandidate[] = [];
  const rename: ClassSyncPreview['rename'] = [];
  let unchanged = 0;

  for (const [code, row] of erpByCode) {
    if (!code) continue;
    const name = clean(row.names) || code;
    const tams = tamsByCode.get(code);

    if (tams) {
      if (clean(tams.name) !== name.slice(0, 100)) {
        rename.push({ id: tams.id, code, from: tams.name, to: name.slice(0, 100) });
      } else {
        unchanged++;
      }
      continue;
    }

    if (norm(row.ClassStatus) !== 'active') continue; // only active ERP classes are created

    create.push({
      code,
      name: name.slice(0, 100),
      programme: clean(row.programme) || null,
      erpDepartment: clean(row.ProgDepartment) || null,
      suggestedDepartment: dept.match(row.ProgDepartment),
      activeStudents: activeByCode.get(code) ?? 0,
    });
  }

  // Most students first: those are the classes that matter for attendance
  create.sort((a, b) => b.activeStudents - a.activeStudents || a.code.localeCompare(b.code));

  const notActiveInErp: ClassSyncPreview['notActiveInErp'] = [];
  const notInErp: ClassSyncPreview['notInErp'] = [];
  for (const c of tamsClasses) {
    if (!c.is_active) continue;
    const erp = erpByCode.get(c.code.toUpperCase());
    if (!erp) notInErp.push({ id: c.id, code: c.code, name: c.name });
    else if (norm(erp.ClassStatus) !== 'active') {
      notActiveInErp.push({ id: c.id, code: c.code, name: c.name, erpStatus: clean(erp.ClassStatus) || 'Unknown' });
    }
  }

  return { create, rename, unchanged, notActiveInErp, notInErp, departments: dept.options };
}

export type ClassSyncApply = {
  create: { code: string; department: string }[]; // classes the admin ticked, with chosen department
  applyRenames: boolean;
};

/**
 * Apply an admin's choices. ERP data is re-read here; from the client we only
 * take which codes to create and the department for each.
 */
export async function applyClassSync(choice: ClassSyncApply, userName: string) {
  const run = await db.erpSyncRun.create({ data: { entity: 'CLASSES', triggeredBy: userName } });

  try {
    const preview = await buildClassSyncPreview();
    const candidates = new Map(preview.create.map(c => [c.code, c]));
    const now = new Date();

    const toCreate = choice.create
      .map(c => ({ cand: candidates.get(clean(c.code).toUpperCase()), department: clean(c.department) }))
      .filter((c): c is { cand: NewClassCandidate; department: string } => !!c.cand && !!c.department);

    let created = 0;
    if (toCreate.length) {
      const res = await db.classes.createMany({
        data: toCreate.map(({ cand, department }) => ({
          name: cand.name,
          code: cand.code,
          description: cand.programme,
          department: department.slice(0, 50),
          created_by: `ERP sync (${userName})`.slice(0, 100),
          erp_synced_at: now,
        })),
        skipDuplicates: true,
      });
      created = res.count;
    }

    let renamed = 0;
    if (choice.applyRenames && preview.rename.length) {
      await db.$transaction(
        preview.rename.map(r =>
          db.classes.update({ where: { id: r.id }, data: { name: r.to, updated_at: now, erp_synced_at: now } })
        )
      );
      renamed = preview.rename.length;
    }

    // Stamp every TAMS class that exists in the ERP, so "last matched" is visible
    const matchedCodes = [
      ...preview.rename.map(r => r.code),
      ...toCreate.map(c => c.cand.code),
    ];
    const allTams = await db.classes.findMany({ select: { code: true } });
    const unchangedCodes = allTams
      .map(c => c.code)
      .filter(code => !matchedCodes.includes(code) && !preview.notInErp.some(n => n.code === code));
    if (unchangedCodes.length) {
      await db.classes.updateMany({ where: { code: { in: unchangedCodes } }, data: { erp_synced_at: now } });
    }

    const result = {
      created,
      renamed,
      unchanged: preview.unchanged + (choice.applyRenames ? 0 : preview.rename.length),
      skipped: preview.create.length - created,
      notInErp: preview.notInErp.length,
    };

    await db.erpSyncRun.update({
      where: { id: run.id },
      data: {
        status: 'SUCCESS',
        finishedAt: new Date(),
        fetched: preview.create.length + preview.rename.length + preview.unchanged,
        created,
        updated: renamed,
        unchanged: result.unchanged,
        missing: result.notInErp,
      },
    });

    return result;
  } catch (err) {
    await db.erpSyncRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', finishedAt: new Date(), error: err instanceof Error ? err.message : String(err) },
    });
    throw err;
  }
}