// src/lib/sync/erp-terms.ts
// Terms from the ERP (dbo.Term), matched to TAMS terms.
//
// • Key = the ERP term name, ignoring case and spaces around the dash
//   ("May- Aug 2026" and "May - Aug 2026" are the same term).
// • Only the previous, current and next ERP terms (by today's date in Nairobi).
// • Existing TAMS terms are never changed: they are linked, and any name or
//   date differences are reported. Only terms TAMS doesn't have are created.
// • New terms start inactive, except the current one when TAMS has no active
//   term covering today (TAMS's current term needs is_active + today in range).

import { db } from '@/lib/db/db';

export type ErpTermRow = {
  ID: number | string;
  type: string | null;
  names: string | null;
  starts: string | Date | null;
  ends: string | Date | null;
};

type ErpTerm = { key: string; name: string; starts: string; ends: string };

export type TermSyncItem = {
  erpName: string;
  starts: string;
  ends: string;
  position: 'previous' | 'current' | 'next';
  action: 'created' | 'linked' | 'already linked';
  tamsId: number;
  tamsName: string;
  differences: string[]; // e.g. 'Name in TAMS: "Term 3 2026"', 'TAMS dates: 2026-09-07 to 2026-12-12'
  activated: boolean;
};

export type TermSyncResult = {
  items: TermSyncItem[];
  duplicates: string[]; // ERP names skipped because their key repeats
  today: string;
};

/** "May- Aug 2026" → "may-aug 2026" */
export const termKey = (name: string) =>
  name.toLowerCase().replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim();

const ymd = (d: string | Date | null): string | null => {
  if (!d) return null;
  const s = typeof d === 'string' ? d : d.toISOString();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};
const toDate = (ymdStr: string) => new Date(`${ymdStr}T00:00:00Z`);
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
const eatToday = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);

/** Share of the ERP term's days that a TAMS term also covers (0–1). */
function overlap(erp: { starts: string; ends: string }, tams: { starts: string; ends: string }) {
  const s = erp.starts > tams.starts ? erp.starts : tams.starts;
  const e = erp.ends < tams.ends ? erp.ends : tams.ends;
  return s > e ? 0 : days(s, e) / days(erp.starts, erp.ends);
}

/** Clean the ERP rows, drop repeated keys, and pick previous / current / next. */
export function pickTermWindow(rows: ErpTermRow[], today: string) {
  const parsed: ErpTerm[] = [];
  for (const r of rows) {
    const name = (r.names ?? '').replace(/\s+/g, ' ').trim();
    const starts = ymd(r.starts);
    const ends = ymd(r.ends);
    if (!name || !starts || !ends || starts > ends) continue;
    parsed.push({ key: termKey(name), name: name.slice(0, 100), starts, ends });
  }

  const counts = new Map<string, number>();
  parsed.forEach(t => counts.set(t.key, (counts.get(t.key) ?? 0) + 1));
  const duplicates = Array.from(new Set(parsed.filter(t => counts.get(t.key)! > 1).map(t => t.name)));
  const terms = parsed.filter(t => counts.get(t.key) === 1).sort((a, b) => a.starts.localeCompare(b.starts));

  const current = terms.filter(t => t.starts <= today && today <= t.ends);
  const from = current.length ? current.map(t => t.starts).sort()[0] : today;
  const to = current.length ? current.map(t => t.ends).sort().reverse()[0] : today;

  const previous = [...terms].reverse().find(t => t.ends < from);
  const next = terms.find(t => t.starts > to);

  const window: { term: ErpTerm; position: TermSyncItem['position'] }[] = [
    ...(previous ? [{ term: previous, position: 'previous' as const }] : []),
    ...current.map(term => ({ term, position: 'current' as const })),
    ...(next ? [{ term: next, position: 'next' as const }] : []),
  ];
  return { window, duplicates };
}

export async function syncTermsFromErp(rows: ErpTermRow[], today = eatToday()): Promise<TermSyncResult> {
  const { window, duplicates } = pickTermWindow(rows, today);

  const tamsTerms = (
    await db.terms.findMany({
      select: {
        id: true, name: true, start_date: true, end_date: true, is_active: true,
        erp_key: true, working_days: true, holidays: true,
      },
      orderBy: { start_date: 'desc' },
    })
  ).map(t => ({ ...t, starts: ymd(t.start_date)!, ends: ymd(t.end_date)! }));

  const used = new Set<number>();
  const now = new Date();
  const items: TermSyncItem[] = [];

  // New terms copy the working week and holidays from the latest TAMS term that has them
  const template = tamsTerms.find(t => t.working_days != null);

  for (const { term, position } of window) {
    const free = tamsTerms.filter(t => !used.has(t.id));
    const byKey = free.find(t => t.erp_key === term.key);
    const byName = byKey ? undefined : free.find(t => !t.erp_key && termKey(t.name) === term.key);
    const byDates = byKey || byName
      ? undefined
      : free
          .filter(t => !t.erp_key && overlap(term, t) >= 0.5)
          .sort((a, b) => overlap(term, b) - overlap(term, a))[0];
    const match = byKey ?? byName ?? byDates;

    if (match) {
      used.add(match.id);
      const differences: string[] = [];
      if (termKey(match.name) !== term.key) differences.push(`Name in TAMS: "${match.name}"`);
      if (match.starts !== term.starts || match.ends !== term.ends) {
        differences.push(`TAMS dates: ${match.starts} to ${match.ends}`);
      }
      await db.terms.update({
        where: { id: match.id },
        data: { erp_key: term.key, erp_synced_at: now }, // link only; nothing else changes
      });
      items.push({
        erpName: term.name, starts: term.starts, ends: term.ends, position,
        action: byKey ? 'already linked' : 'linked',
        tamsId: match.id, tamsName: match.name, differences, activated: false,
      });
      continue;
    }

    const created = await db.terms.create({
      data: {
        name: term.name,
        start_date: toDate(term.starts),
        end_date: toDate(term.ends),
        is_active: false,
        working_days: template?.working_days ?? [1, 2, 3, 4, 5], // same default as POST /api/terms
        holidays: [], // holidays are date-specific; the school adds this term's own
        updated_at: now,
        erp_key: term.key,
        erp_synced_at: now,
      },
      select: { id: true, name: true },
    });
    tamsTerms.push({
      id: created.id, name: created.name, start_date: toDate(term.starts), end_date: toDate(term.ends),
      is_active: false, erp_key: term.key, working_days: null, holidays: null, starts: term.starts, ends: term.ends,
    });
    used.add(created.id);
    items.push({
      erpName: term.name, starts: term.starts, ends: term.ends, position,
      action: 'created', tamsId: created.id, tamsName: created.name, differences: [], activated: false,
    });
  }

  // The current term must be active for TAMS to treat it as current — but only
  // switch it on if no other active TAMS term already covers today.
  const activeToday = await db.terms.findFirst({
    where: { is_active: true, start_date: { lte: toDate(today) }, end_date: { gte: toDate(today) } },
    select: { id: true },
  });
  if (!activeToday) {
    const current = items.find(i => i.position === 'current');
    if (current) {
      await db.terms.update({ where: { id: current.tamsId }, data: { is_active: true, updated_at: now } });
      current.activated = true;
    }
  }

  return { items, duplicates, today };
}