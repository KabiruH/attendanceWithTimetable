// src/app/(dashboard)/erp-sync/page.tsx
// ERP Sync: what the school's ERP sent last, and anything needing an admin.
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { ErpTermsReport } from '@/components/terms/ErpTermsReport';
import { ErpStaffReview } from '@/components/erp/ErpStaffReview';

type Run<T> = {
  ok: boolean;
  at: string;
  error: string | null;
  counts: { fetched: number; created: number; updated: number; unchanged: number; missing: number };
  details: T | null;
} | null;

type Report = {
  TERMS: Run<unknown>;
  DEPARTMENTS: Run<{ created: string[]; linked: string[]; differences: { erp: string; tams: string }[]; tamsOnly: string[]; unchanged: number }>;
  SUBJECTS: Run<{ received: number; matchedInTams: number; created?: number; createdInactive?: number; nameDifferences: { code: string; erp: string; tams: string }[] }>;
  STAFF: Run<{ received: number; linked: number; added: number; autoAdd: boolean }>;
  CLASSES: Run<{ created: number; renamed: number; needsDepartment: { code: string }[] }>;
  STUDENTS: Run<unknown>;
  TRAINERS: Run<{
    lines: number; added: number; alreadyInTams: number; classSubjectsCreated: number; subjectsCreated: string[];
    conflicts: { term: string; classCode: string; subjectCode: string; erpTrainer: string; tamsTrainers: string[] }[];
    unplaced: { reason: string; count: number; examples: string[] }[];
  }>;
};

const when = (iso: string) => new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });

export default function ErpSyncPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [requested, setRequested] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch('/api/erp/report', { credentials: 'include' });
    setReport(res.ok ? await res.json() : null);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const syncNow = async () => {
    const res = await fetch('/api/erp/auto-sync', { method: 'POST', credentials: 'include' });
    if (res.ok) setRequested(true);
  };

  const d = report?.DEPARTMENTS;
  const s = report?.SUBJECTS;
  const t = report?.TRAINERS;

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">ERP Sync</h1>
          <p className="text-sm text-slate-500">
            Terms, departments, staff, classes, students and trainer assignments from the school&apos;s ERP.
            Nothing already in TAMS is overwritten; differences are listed here for you to decide.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50">Refresh</button>
          <button onClick={syncNow} disabled={requested}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
            <RefreshCw className="h-4 w-4" /> {requested ? 'Requested: runs within 2 minutes' : 'Sync now'}
          </button>
        </div>
      </div>

      {loading && !report && <div className="py-10 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-400" /></div>}

      {report && (
        <>
          {/* Overview */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(['TERMS', 'DEPARTMENTS', 'SUBJECTS', 'STAFF', 'CLASSES', 'STUDENTS', 'TRAINERS'] as const).map(k => {
              const r = report[k];
              const label = { TERMS: 'Terms', DEPARTMENTS: 'Departments', SUBJECTS: 'Subjects', STAFF: 'Staff', CLASSES: 'Classes', STUDENTS: 'Students', TRAINERS: 'Trainer assignments' }[k];
              return (
                <div key={k} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
                  <div className="flex items-center gap-2 font-medium text-slate-800">
                    {!r ? <span className="h-2 w-2 rounded-full bg-slate-300" /> : r.ok ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
                    {label}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {!r ? 'Not synced yet' : r.ok ? `${when(r.at)} · ${r.counts.fetched.toLocaleString()} from ERP` : `Failed ${when(r.at)}`}
                  </div>
                  {r && !r.ok && r.error && <div className="mt-1 text-xs text-amber-800">{r.error}</div>}
                </div>
              );
            })}
          </div>

          <ErpTermsReport />

          {/* Departments */}
          <Section title="Departments">
            {!d?.details ? <Empty /> : (
              <div className="space-y-2 text-sm text-slate-700">
                <p>
                  {d.details.unchanged + d.details.linked.length} linked
                  {d.details.created.length > 0 && <>, {d.details.created.length} created: {d.details.created.join(', ')}</>}.
                </p>
                {d.details.differences.length > 0 && (
                  <p className="text-amber-800">Renamed in the ERP since linking: {d.details.differences.map(x => `${x.tams} → ${x.erp}`).join('; ')}</p>
                )}
                {d.details.tamsOnly.length > 0 && (
                  <p className="text-slate-500">In TAMS but not in the ERP (left as they are): {d.details.tamsOnly.join(', ')}</p>
                )}
              </div>
            )}
          </Section>

          {/* Staff */}
          <Section title="Staff">
            <ErpStaffReview />
          </Section>

          {/* Trainer assignments */}
          <Section title="Trainer assignments">
            {!t?.details ? <Empty /> : (
              <div className="space-y-3 text-sm text-slate-700">
                <p>
                  {t.details.added} assignment{t.details.added === 1 ? '' : 's'} added this sync, {t.details.alreadyInTams} already in TAMS
                  {t.details.classSubjectsCreated > 0 && <>, {t.details.classSubjectsCreated} class-subjects created</>}.
                  {' '}<Link href="/timetable/adminAssignment" className="text-blue-700 hover:underline">Open Class/Subject Assignment →</Link>
                </p>
                {t.details.subjectsCreated.length > 0 && (
                  <p className="rounded-md bg-blue-50 px-3 py-2 text-blue-900">
                    {t.details.subjectsCreated.length} subjects were created from the ERP with default lesson settings (single, 1 per week).
                    Set their lesson type and sessions in <Link href="/subjects" className="underline">Subjects</Link> before generating:{' '}
                    {t.details.subjectsCreated.slice(0, 12).join(', ')}{t.details.subjectsCreated.length > 12 && '…'}
                  </p>
                )}
                {t.details.conflicts.length > 0 && (
                  <div>
                    <p className="mb-1 font-medium text-amber-800">
                      {t.details.conflicts.length} not added because TAMS already has a different trainer (TAMS kept):
                    </p>
                    <div className="max-h-64 overflow-auto rounded-md border border-slate-200">
                      <table className="min-w-full text-sm">
                        <thead className="sticky top-0 bg-slate-50 text-left">
                          <tr>{['Term', 'Class', 'Subject', 'ERP trainer', 'TAMS trainer'].map(h => <th key={h} className="px-3 py-2 font-semibold text-slate-700">{h}</th>)}</tr>
                        </thead>
                        <tbody>
                          {t.details.conflicts.map((c, i) => (
                            <tr key={i} className="border-t border-slate-100">
                              <td className="px-3 py-1.5">{c.term}</td><td className="px-3 py-1.5 font-mono text-xs">{c.classCode}</td>
                              <td className="px-3 py-1.5 font-mono text-xs">{c.subjectCode}</td><td className="px-3 py-1.5">{c.erpTrainer}</td>
                              <td className="px-3 py-1.5">{c.tamsTrainers.join(', ')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                {t.details.unplaced.length > 0 && (
                  <div>
                    <p className="mb-1 font-medium text-slate-800">Couldn&apos;t be placed yet:</p>
                    <ul className="space-y-1">
                      {t.details.unplaced.map(u => (
                        <li key={u.reason}>
                          <span className="font-medium">{u.count}</span> × {u.reason}
                          <span className="text-xs text-slate-500"> (e.g. {u.examples.join(', ')})</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1 text-xs text-slate-500">These are retried at every sync, so they fill in once the staff link or class exists.</p>
                  </div>
                )}
              </div>
            )}
          </Section>

          {/* Subjects */}
          <Section title="Subjects">
            {!s?.details ? <Empty /> : (
              <div className="space-y-2 text-sm text-slate-700">
                <p>
                  {s.details.received.toLocaleString()} subjects in the ERP. {s.details.matchedInTams.toLocaleString()} already in TAMS (left as they are)
                  {(s.details.created ?? 0) > 0 && (
                    <>, {s.details.created!.toLocaleString()} created this sync
                      {(s.details.createdInactive ?? 0) > 0 && <> ({s.details.createdInactive!.toLocaleString()} closed in the ERP, so created inactive)</>}
                    </>
                  )}.
                </p>
                {(s.details.created ?? 0) > 0 && (
                  <p className="rounded-md bg-blue-50 px-3 py-2 text-blue-900">
                    New subjects start with default lesson settings (single, 1 per week). Set lesson type and sessions in{' '}
                    <Link href="/subjects" className="underline">Subjects</Link> before generating a timetable.
                  </p>
                )}
                {s.details.nameDifferences.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-amber-800">{s.details.nameDifferences.length} subjects are named differently in TAMS (left as they are)</summary>
                    <ul className="mt-1 space-y-0.5 text-xs">
                      {s.details.nameDifferences.map(n => <li key={n.code}><span className="font-mono">{n.code}</span>: TAMS &ldquo;{n.tams}&rdquo;, ERP &ldquo;{n.erp}&rdquo;</li>)}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">{title}</h2>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Empty() {
  return <p className="text-sm text-slate-500">Not synced yet. It will appear after the next sync.</p>;
}