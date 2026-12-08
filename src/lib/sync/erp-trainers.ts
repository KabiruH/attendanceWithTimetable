// src/lib/sync/erp-trainers.ts
// ERP trainer assignments (TeacherSubject + TeacherSubjectDetails) merged into
// TAMS class-subjects and trainer assignments, for the terms the terms sync linked.
//
// Merge rules — nothing in TAMS is ever overwritten or removed:
//   • a class-subject that doesn't exist for the term is created (active, with the
//     subject's own lesson type and sessions per week)
//   • a trainer is added to a class-subject only if TAMS has no trainer on it yet,
//     or the ERP trainer is already the one assigned. If TAMS has a DIFFERENT
//     trainer, it is reported as a conflict instead: adding a second trainer
//     would make the generator split the lessons between them.
//   • lines that can't be placed (trainer not linked, class not in TAMS, …) are
//     counted by reason for the ERP Sync page.

import { db } from '@/lib/db/db';
import { cleanText } from '@/lib/sync/erp-run';
import { ensureSubjects, subjectCode } from '@/lib/sync/erp-subjects';

export type ErpTrainerRow = { EmpNo: string; Term: string; Class: string | null; Subject: string | null };

export type TrainerSyncResult = {
  lines: number;
  added: number;               // new trainer assignments
  alreadyInTams: number;       // ERP assignment already present
  classSubjectsCreated: number;
  subjectsCreated: string[];   // subject codes created in TAMS (set their lesson settings)
  conflicts: { term: string; classCode: string; subjectCode: string; erpTrainer: string; tamsTrainers: string[] }[];
  unplaced: { reason: string; count: number; examples: string[] }[];
};

const compact = (s: string) => s.toLowerCase().replace(/\s+/g, '');
const up = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

export async function syncTrainerAssignments(rows: ErpTrainerRow[]): Promise<TrainerSyncResult> {
  const [terms, trainers, classes] = await Promise.all([
    db.terms.findMany({ where: { erp_key: { not: null } }, select: { id: true, name: true, erp_key: true } }),
    db.users.findMany({ where: { erp_emp_no: { not: null } }, select: { id: true, name: true, erp_emp_no: true } }),
    db.classes.findMany({ select: { id: true, code: true } }),
  ]);
  const termByKey = new Map(terms.map(t => [compact(t.erp_key!), t]));
  const trainerByEmp = new Map(trainers.map(t => [up(t.erp_emp_no), t]));
  const classByCode = new Map(classes.map(c => [up(c.code), c]));
  const trainerName = new Map(trainers.map(t => [t.id, t.name]));

  const unplaced = new Map<string, { count: number; examples: Set<string> }>();
  const skip = (reason: string, example: string) => {
    const u = unplaced.get(reason) ?? { count: 0, examples: new Set<string>() };
    u.count++;
    if (u.examples.size < 8) u.examples.add(example);
    unplaced.set(reason, u);
  };

  // Resolve each ERP line to TAMS ids
  type Line = { trainerId: number; termId: number; termName: string; classId: number; classCode: string; subject: string; emp: string };
  const seen = new Set<string>();
  const resolved: Line[] = [];
  for (const r of rows) {
    const emp = cleanText(r.EmpNo, 50);
    const subject = subjectCode(r.Subject);
    const classCode = up(r.Class);
    if (!emp || !subject || !classCode || !r.Term) continue;
    const dedupe = `${up(emp)}|${compact(r.Term)}|${classCode}|${subject}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    const term = termByKey.get(compact(r.Term));
    if (!term) { skip('Term not linked in TAMS', r.Term); continue; }
    const trainer = trainerByEmp.get(up(emp));
    if (!trainer) { skip('Trainer not linked to a TAMS user (see Staff)', emp); continue; }
    const cls = classByCode.get(classCode);
    if (!cls) { skip('Class not in TAMS (run the class sync)', classCode); continue; }
    resolved.push({ trainerId: trainer.id, termId: term.id, termName: term.name, classId: cls.id, classCode, subject, emp });
  }

  // Subjects: existing TAMS ones, or created from the ERP list
  const { subjects, created: subjectsCreated } = await ensureSubjects(resolved.map(l => l.subject));
  const lines = resolved.filter(l => {
    if (subjects.has(l.subject)) return true;
    skip('Subject code not in the ERP subject list', l.subject);
    return false;
  });

  const termIds = Array.from(new Set(lines.map(l => l.termId)));
  const csKey = (classId: number, subjectId: number, termId: number) => `${classId}|${subjectId}|${termId}`;

  // Class-subjects: create the missing ones in one go, then read them all back
  const loadClassSubjects = async () =>
    new Map(
      (termIds.length
        ? await db.classsubjects.findMany({
            where: { term_id: { in: termIds } },
            select: { id: true, class_id: true, subject_id: true, term_id: true },
          })
        : []
      ).map(cs => [csKey(cs.class_id, cs.subject_id, cs.term_id), cs.id])
    );
  let classSubjects = await loadClassSubjects();

  const toCreate = new Map<string, { class_id: number; subject_id: number; term_id: number; sessions_per_week: number; lesson_type: string }>();
  for (const l of lines) {
    const s = subjects.get(l.subject)!;
    const k = csKey(l.classId, s.id, l.termId);
    if (!classSubjects.has(k) && !toCreate.has(k)) {
      toCreate.set(k, { class_id: l.classId, subject_id: s.id, term_id: l.termId, sessions_per_week: s.sessions_per_week, lesson_type: s.lesson_type });
    }
  }
  if (toCreate.size) {
    const now = new Date();
    await db.classsubjects.createMany({
      data: Array.from(toCreate.values()).map(cs => ({ ...cs, assigned_by: 'ERP sync', is_active: true, activated_at: now })),
      skipDuplicates: true,
    });
    classSubjects = await loadClassSubjects();
  }

  // Existing trainer assignments per class-subject
  const csIds = Array.from(new Set(lines.map(l => classSubjects.get(csKey(l.classId, subjects.get(l.subject)!.id, l.termId))!)));
  const existing = new Map<number, Set<number>>();
  for (let i = 0; i < csIds.length; i += 1000) {
    for (const a of await db.trainersubjectassignments.findMany({
      where: { class_subject_id: { in: csIds.slice(i, i + 1000) } },
      select: { class_subject_id: true, trainer_id: true },
    })) {
      const set = existing.get(a.class_subject_id) ?? new Set<number>();
      set.add(a.trainer_id);
      existing.set(a.class_subject_id, set);
    }
  }

  // Merge
  const newAssignments: { trainer_id: number; subject_id: number; term_id: number; class_subject_id: number }[] = [];
  const conflicts: TrainerSyncResult['conflicts'] = [];
  let alreadyInTams = 0;
  for (const l of lines) {
    const s = subjects.get(l.subject)!;
    const csId = classSubjects.get(csKey(l.classId, s.id, l.termId))!;
    const tamsTrainers = existing.get(csId);
    if (tamsTrainers?.has(l.trainerId)) { alreadyInTams++; continue; }
    if (tamsTrainers && tamsTrainers.size > 0) { // TAMS already has someone else on this class-subject
      conflicts.push({
        term: l.termName, classCode: l.classCode, subjectCode: l.subject,
        erpTrainer: trainerName.get(l.trainerId) ?? l.emp,
        tamsTrainers: Array.from(tamsTrainers).map(id => trainerName.get(id) ?? `User #${id}`),
      });
      continue;
    }
    newAssignments.push({ trainer_id: l.trainerId, subject_id: s.id, term_id: l.termId, class_subject_id: csId });
  }

  let added = 0;
  if (newAssignments.length) {
    added = (await db.trainersubjectassignments.createMany({ data: newAssignments, skipDuplicates: true })).count;
    // Trainers also need the class itself for the term
    await db.trainerclassassignments.createMany({
      data: Array.from(
        new Map(
          lines
            .filter(l => newAssignments.some(n => n.trainer_id === l.trainerId && n.term_id === l.termId))
            .map(l => [`${l.trainerId}|${l.classId}|${l.termId}`, { trainer_id: l.trainerId, class_id: l.classId, term_id: l.termId, assigned_by: 'ERP sync' }])
        ).values()
      ),
      skipDuplicates: true,
    });
  }

  return {
    lines: rows.length,
    added,
    alreadyInTams,
    classSubjectsCreated: toCreate.size,
    subjectsCreated,
    conflicts,
    unplaced: Array.from(unplaced.entries()).map(([reason, u]) => ({ reason, count: u.count, examples: Array.from(u.examples) })),
  };
}