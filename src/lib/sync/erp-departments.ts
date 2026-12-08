// src/lib/sync/erp-departments.ts
// ERP departments (dbo.Department) → TAMS departments, matched by name.
// Missing ones are created (code = the name cut to 20 characters, as TAMS does);
// existing ones are linked and never changed.

import { db } from '@/lib/db/db';
import { cleanText, sameText } from '@/lib/sync/erp-run';

export type ErpDepartmentRow = { ID: number | string; names: string | null };

export type DepartmentSyncResult = {
  created: string[];
  linked: string[];
  differences: { erp: string; tams: string }[]; // linked by ID, but the name has since changed
  tamsOnly: string[]; // active TAMS departments not in the ERP
  unchanged: number;
};

const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The name cut to 20 characters, with -2, -3… added if that code is taken. */
function uniqueCode(name: string, used: Set<string>) {
  const base = name.slice(0, 20).trim();
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const code = base.slice(0, 20 - suffix.length).trim() + suffix;
    if (!used.has(code.toLowerCase())) return code;
  }
}

export async function syncDepartments(rows: ErpDepartmentRow[]) {
  // Clean and de-duplicate by name
  const erp = new Map<string, { id: number; name: string }>();
  for (const r of rows) {
    const name = cleanText(r.names, 100);
    const id = Number(r.ID);
    if (name && Number.isFinite(id) && !erp.has(key(name))) erp.set(key(name), { id, name });
  }

  const tams = await db.departments.findMany({ select: { id: true, name: true, code: true, erp_id: true, is_active: true } });
  const usedCodes = new Set(tams.map(d => d.code.toLowerCase()));
  const result: DepartmentSyncResult = { created: [], linked: [], differences: [], tamsOnly: [], unchanged: 0 };
  const linkedIds = new Set<number>();

  for (const e of erp.values()) {
    const match = tams.find(d => d.erp_id === e.id) ?? tams.find(d => d.erp_id == null && sameText(d.name, e.name));

    if (match) {
      linkedIds.add(match.id);
      if (match.erp_id !== e.id) {
        await db.departments.update({ where: { id: match.id }, data: { erp_id: e.id } });
        match.erp_id = e.id;
        result.linked.push(e.name);
      } else {
        result.unchanged++;
      }
      if (!sameText(match.name, e.name)) result.differences.push({ erp: e.name, tams: match.name });
      continue;
    }

    const code = uniqueCode(e.name, usedCodes);
    usedCodes.add(code.toLowerCase());
    const created = await db.departments.create({
      data: { name: e.name, code, created_by: 'ERP sync', erp_id: e.id },
      select: { id: true },
    });
    linkedIds.add(created.id);
    result.created.push(e.name);
  }

  result.tamsOnly = tams.filter(d => d.is_active && !linkedIds.has(d.id) && d.erp_id == null).map(d => d.name);
  return result;
}