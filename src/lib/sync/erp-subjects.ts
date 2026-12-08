// src/lib/sync/erp-subjects.ts
// ERP subjects (dbo.Subjects) are kept in ErpSubject. A TAMS subject is only
// created when a trainer assignment needs it; existing TAMS subjects (matched by
// code) are never changed, so lesson type, sessions per week, rooms and the
// online setting stay as the timetable admin set them.

import { db } from '@/lib/db/db';
import { cleanText, sameText } from '@/lib/sync/erp-run';

export type ErpSubjectRow = { Code: string; Names: string | null; Department: string | null; closed: boolean | number | null };

export type SubjectStageResult = {
  received: number;
  matchedInTams: number;
  nameDifferences: { code: string; erp: string; tams: string }[]; // first 50
};

export const subjectCode = (s: unknown) => cleanText(s, 100)?.toUpperCase() ?? null;

export async function stageSubjects(rows: ErpSubjectRow[]): Promise<SubjectStageResult> {
  const receivedAt = new Date();
  const byCode = new Map<string, { code: string; name: string | null; department: string | null; closed: boolean; receivedAt: Date }>();
  for (const r of rows) {
    const code = subjectCode(r.Code);
    if (!code) continue;
    byCode.set(code, {
      code,
      name: cleanText(r.Names, 200),
      department: cleanText(r.Department, 100),
      closed: r.closed === true || r.closed === 1,
      receivedAt,
    });
  }
  const data = Array.from(byCode.values());
  if (!data.length) return { received: 0, matchedInTams: 0, nameDifferences: [] }; // never wipe on an empty send

  await db.erpSubject.deleteMany({});
  for (let i = 0; i < data.length; i += 2000) {
    await db.erpSubject.createMany({ data: data.slice(i, i + 2000) });
  }

  const tams = await db.subjects.findMany({ select: { code: true, name: true } });
  let matched = 0;
  const nameDifferences: SubjectStageResult['nameDifferences'] = [];
  for (const t of tams) {
    const e = byCode.get(t.code.trim().toUpperCase());
    if (!e) continue;
    matched++;
    if (e.name && !sameText(e.name, t.name) && nameDifferences.length < 50) {
      nameDifferences.push({ code: t.code, erp: e.name, tams: t.name });
    }
  }
  return { received: data.length, matchedInTams: matched, nameDifferences };
}

export type TamsSubject = { id: number; code: string; sessions_per_week: number; lesson_type: string };

/**
 * TAMS subjects for these codes, creating any that exist only in the ERP.
 * Returns the subjects found or created, plus the codes the ERP doesn't know.
 */
export async function ensureSubjects(codes: string[]) {
  const wanted = Array.from(new Set(codes.map(c => c.toUpperCase())));
  const select = { id: true, code: true, sessions_per_week: true, lesson_type: true } as const;
  const found = new Map<string, TamsSubject>();
  const created: string[] = [];

  for (let i = 0; i < wanted.length; i += 1000) {
    const chunk = wanted.slice(i, i + 1000);
    for (const s of await db.subjects.findMany({ where: { code: { in: chunk } }, select })) {
      found.set(s.code.trim().toUpperCase(), s);
    }
  }

  const missing = wanted.filter(c => !found.has(c));
  const fromErp = missing.length ? await db.erpSubject.findMany({ where: { code: { in: missing } } }) : [];
  const unknown = missing.filter(c => !fromErp.some(e => e.code === c));

  if (fromErp.length) {
    await db.subjects.createMany({
      data: fromErp.map(e => ({
        code: e.code,
        name: (e.name ?? e.code).slice(0, 100),
        department: (e.department ?? 'General').slice(0, 50),
        created_by: 'ERP sync',
      })),
      skipDuplicates: true,
    });
    for (const s of await db.subjects.findMany({ where: { code: { in: fromErp.map(e => e.code) } }, select })) {
      found.set(s.code.trim().toUpperCase(), s);
      created.push(s.code);
    }
  }

  return { subjects: found, created, unknown };
}