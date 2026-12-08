// src/lib/sync/erp-staff.ts
// ERP staff (dbo.hrpEmployee) ↔ TAMS users.
//
// Every sync:
//   • stores the ERP staff list (ErpEmployee)
//   • links TAMS users to ERP staff by national ID (users.id_number = IDNo),
//     filling users.erp_emp_no — the key trainer assignments use
//   • adds ERP staff to TAMS only when automatic adding is on. It switches on
//     by itself for a new TAMS database (no staff yet); on an existing system
//     an admin reviews the differences and adds, links or updates.
// TAMS users are never changed by the sync itself. ERP passwords are never read:
// staff log in through TAMS's own accounts.

import { db } from '@/lib/db/db';
import { cleanText, sameText } from '@/lib/sync/erp-run';
import { getBridgeState } from '@/lib/sync/erp-auto-sync';

export type ErpStaffRow = {
  EmpNo: string;
  Names: string | null;
  IDNo: string | null;
  Gender: string | null;
  Department: string | null;
  Cell: string | null;
  WEmail: string | null;
  PEmail: string | null;
  Terminated: boolean | number | null;
};

type ErpEmployee = {
  empNo: string; name: string | null; idNo: string | null; gender: string | null;
  department: string | null; phone: string | null; email: string | null; terminated: boolean;
};

/** National IDs: ignore spaces and case. */
const idKey = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '').toUpperCase();
const empKey = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();
const validEmail = (s: string | null) => (s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s.toLowerCase() : null);

const userSelect = {
  id: true, name: true, id_number: true, role: true, department: true, is_active: true, erp_emp_no: true, email: true,
} as const;

// ── Sync ─────────────────────────────────────────────────────────────────────

export async function syncStaff(rows: ErpStaffRow[]) {
  const receivedAt = new Date();
  const staff = new Map<string, ErpEmployee & { receivedAt: Date }>();
  for (const r of rows) {
    const empNo = cleanText(r.EmpNo, 50);
    if (!empNo) continue;
    staff.set(empKey(empNo), {
      empNo,
      name: cleanText(r.Names, 100),
      idNo: cleanText(r.IDNo, 50),
      gender: cleanText(r.Gender, 10),
      department: cleanText(r.Department, 100),
      phone: cleanText(r.Cell, 20),
      email: validEmail(cleanText(r.WEmail, 100)) ?? validEmail(cleanText(r.PEmail, 100)),
      terminated: r.Terminated === true || r.Terminated === 1,
      receivedAt,
    });
  }
  const list = Array.from(staff.values());
  if (!list.length) return { received: 0, linked: 0, added: 0, autoAdd: false };

  await db.erpEmployee.deleteMany({});
  for (let i = 0; i < list.length; i += 1000) {
    await db.erpEmployee.createMany({ data: list.slice(i, i + 1000) });
  }

  // Link by national ID
  const users = await db.users.findMany({ select: userSelect });
  const linkedEmp = new Set(users.map(u => empKey(u.erp_emp_no)).filter(Boolean));
  const unlinkedById = new Map(users.filter(u => !u.erp_emp_no).map(u => [idKey(u.id_number), u]));
  let linked = 0;
  for (const e of list) {
    if (!e.idNo || linkedEmp.has(empKey(e.empNo))) continue;
    const u = unlinkedById.get(idKey(e.idNo));
    if (!u) continue;
    await db.users.update({ where: { id: u.id }, data: { erp_emp_no: e.empNo } });
    unlinkedById.delete(idKey(e.idNo));
    linkedEmp.add(empKey(e.empNo));
    linked++;
  }

  // Add automatically: always on a new TAMS database, afterwards only if switched on
  const state = await getBridgeState();
  const newDatabase = users.every(u => u.role === 'admin');
  let added = 0;
  if (state.autoAddStaff || newDatabase) {
    added = await addStaff(list.filter(e => !linkedEmp.has(empKey(e.empNo))));
    if (newDatabase && added > 0 && !state.autoAddStaff) {
      await db.erpBridgeState.update({ where: { id: 1 }, data: { autoAddStaff: true } });
    }
  }

  return { received: list.length, linked, added, autoAdd: state.autoAddStaff || newDatabase };
}

/**
 * Create TAMS users for ERP staff. Skips terminated staff, staff without a
 * national ID, and IDs or staff numbers TAMS already has. Returns how many were added.
 */
async function addStaff(candidates: ErpEmployee[]) {
  const users = await db.users.findMany({ select: { id_number: true, email: true, erp_emp_no: true } });
  const usedIds = new Set(users.map(u => idKey(u.id_number)));
  const usedEmails = new Set(users.map(u => (u.email ?? '').toLowerCase()).filter(Boolean));
  const usedEmp = new Set(users.map(u => empKey(u.erp_emp_no)).filter(Boolean));

  const data = [];
  for (const e of candidates) {
    if (e.terminated || !e.idNo || usedIds.has(idKey(e.idNo)) || usedEmp.has(empKey(e.empNo))) continue;
    const email = e.email && !usedEmails.has(e.email) ? e.email : null;
    usedIds.add(idKey(e.idNo));
    if (email) usedEmails.add(email);
    data.push({
      name: e.name ?? e.empNo,
      id_number: e.idNo,
      role: 'employee',
      phone_number: e.phone ?? '',
      gender: e.gender ?? '',
      department: e.department,
      email,
      created_by: 'ERP sync',
      erp_emp_no: e.empNo,
    });
  }
  if (!data.length) return 0;
  return (await db.users.createMany({ data, skipDuplicates: true })).count;
}

// ── Review (admin) ───────────────────────────────────────────────────────────

export type StaffReview = {
  receivedAt: string | null;
  autoAdd: boolean;
  counts: { erpStaff: number; linked: number; erpOnly: number; tamsOnly: number; differences: number };
  erpOnly: { empNo: string; name: string | null; idNo: string | null; department: string | null; problem: string | null }[];
  tamsOnly: { userId: number; name: string; idNumber: string; department: string | null; role: string }[];
  differences: {
    empNo: string; userId: number; tamsName: string; erpName: string | null;
    issues: ('name' | 'department' | 'terminated')[];
    tamsDepartment: string | null; erpDepartment: string | null;
  }[];
};

export async function getStaffReview(): Promise<StaffReview> {
  const [erp, users, state] = await Promise.all([
    db.erpEmployee.findMany({ orderBy: { name: 'asc' } }),
    db.users.findMany({ select: userSelect, orderBy: { name: 'asc' } }),
    getBridgeState(),
  ]);

  const byEmp = new Map(users.filter(u => u.erp_emp_no).map(u => [empKey(u.erp_emp_no), u]));
  const byId = new Map(users.map(u => [idKey(u.id_number), u]));

  const erpOnly: StaffReview['erpOnly'] = [];
  const differences: StaffReview['differences'] = [];

  for (const e of erp) {
    const u = byEmp.get(empKey(e.empNo));
    if (!u) {
      if (e.terminated) continue;
      const holder = e.idNo ? byId.get(idKey(e.idNo)) : undefined;
      erpOnly.push({
        empNo: e.empNo, name: e.name, idNo: e.idNo, department: e.department,
        problem: !e.idNo
          ? 'No ID number in the ERP: link manually'
          : holder
            ? `ID number already belongs to ${holder.name}, who is linked to another staff number`
            : null,
      });
      continue;
    }
    const issues: StaffReview['differences'][number]['issues'] = [];
    if (e.name && !sameText(e.name, u.name)) issues.push('name');
    if (e.department && !sameText(e.department, u.department)) issues.push('department');
    if (e.terminated && u.is_active) issues.push('terminated');
    if (issues.length) {
      differences.push({
        empNo: e.empNo, userId: u.id, tamsName: u.name, erpName: e.name, issues,
        tamsDepartment: u.department, erpDepartment: e.department,
      });
    }
  }

  const tamsOnly = users
    .filter(u => !u.erp_emp_no && u.is_active && u.role !== 'admin')
    .map(u => ({ userId: u.id, name: u.name, idNumber: u.id_number, department: u.department, role: u.role }));

  return {
    receivedAt: erp[0]?.receivedAt.toISOString() ?? null,
    autoAdd: state.autoAddStaff,
    counts: { erpStaff: erp.length, linked: byEmp.size, erpOnly: erpOnly.length, tamsOnly: tamsOnly.length, differences: differences.length },
    erpOnly,
    tamsOnly,
    differences,
  };
}

export type StaffAction =
  | { action: 'add'; empNo: string }
  | { action: 'addAll' }
  | { action: 'link'; empNo: string; userId: number }
  | { action: 'update'; empNo: string; field: 'name' | 'department' }
  | { action: 'deactivate'; empNo: string }
  | { action: 'autoAdd'; value: boolean };

export async function applyStaffAction(a: StaffAction): Promise<{ ok: true; message: string }> {
  if (a.action === 'autoAdd') {
    await getBridgeState();
    await db.erpBridgeState.update({ where: { id: 1 }, data: { autoAddStaff: a.value } });
    return { ok: true, message: a.value ? 'New ERP staff will be added automatically.' : 'New ERP staff will wait for review.' };
  }

  if (a.action === 'addAll') {
    const review = await getStaffReview();
    const candidates = await db.erpEmployee.findMany({
      where: { empNo: { in: review.erpOnly.filter(e => !e.problem).map(e => e.empNo) } },
    });
    const n = await addStaff(candidates);
    return { ok: true, message: `${n} staff added.` };
  }

  const e = await db.erpEmployee.findUnique({ where: { empNo: a.empNo } });
  if (!e) throw new Error('That staff number is not in the latest ERP list.');

  if (a.action === 'add') {
    const n = await addStaff([e]);
    if (!n) throw new Error('Could not add: no ID number, ID already in TAMS, or terminated in the ERP.');
    return { ok: true, message: `${e.name ?? e.empNo} added.` };
  }

  if (a.action === 'link') {
    const taken = await db.users.findFirst({ where: { erp_emp_no: e.empNo }, select: { name: true } });
    if (taken) throw new Error(`Staff number ${e.empNo} is already linked to ${taken.name}.`);
    await db.users.update({ where: { id: a.userId }, data: { erp_emp_no: e.empNo } });
    return { ok: true, message: `Linked to ${e.empNo}.` };
  }

  const user = await db.users.findFirst({ where: { erp_emp_no: e.empNo }, select: { id: true } });
  if (!user) throw new Error('This staff member is not linked to a TAMS user.');

  if (a.action === 'update') {
    const value = a.field === 'name' ? e.name : e.department;
    if (!value) throw new Error('The ERP has no value for that field.');
    await db.users.update({ where: { id: user.id }, data: { [a.field]: value, updated_at: new Date() } });
    return { ok: true, message: `${a.field === 'name' ? 'Name' : 'Department'} updated from the ERP.` };
  }

  // deactivate
  await db.users.update({ where: { id: user.id }, data: { is_active: false, updated_at: new Date() } });
  return { ok: true, message: `${e.name ?? e.empNo} deactivated in TAMS.` };
}