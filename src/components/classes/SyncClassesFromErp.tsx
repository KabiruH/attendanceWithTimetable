// src/components/classes/SyncClassesFromErp.tsx
'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, X } from 'lucide-react';

type Candidate = {
  code: string;
  name: string;
  programme: string | null;
  erpDepartment: string | null;
  suggestedDepartment: string | null;
  activeStudents: number;
};

type Preview = {
  create: Candidate[];
  rename: { id: number; code: string; from: string; to: string }[];
  unchanged: number;
  notActiveInErp: { id: number; code: string; name: string; erpStatus: string }[];
  notInErp: { id: number; code: string; name: string }[];
  departments: string[];
  receivedAt: string | null;
};

type Result = { created: number; renamed: number; unchanged: number; skipped: number; notInErp: number };

export function SyncClassesFromErp({ onSynced }: { onSynced?: () => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [department, setDepartment] = useState<Record<string, string>>({});
  const [applyRenames, setApplyRenames] = useState(true);
  const [onlyWithStudents, setOnlyWithStudents] = useState(true);

  const openPreview = async () => {
    setOpen(true);
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/classes/erp-sync', { credentials: 'include' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Failed to load preview');
      setPreview(body);
      // Pre-select classes that have active students; pre-fill matched departments
      setSelected(Object.fromEntries(body.create.map((c: Candidate) => [c.code, c.activeStudents > 0])));
      setDepartment(Object.fromEntries(body.create.map((c: Candidate) => [c.code, c.suggestedDepartment ?? ''])));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load preview');
    } finally {
      setLoading(false);
    }
  };

  const visible = useMemo(
    () => (preview?.create ?? []).filter(c => !onlyWithStudents || c.activeStudents > 0),
    [preview, onlyWithStudents]
  );
  const chosen = visible.filter(c => selected[c.code]);
  const missingDept = chosen.filter(c => !department[c.code]);
  const allVisibleSelected = visible.length > 0 && visible.every(c => selected[c.code]);

  const toggleAll = () =>
    setSelected(prev => ({ ...prev, ...Object.fromEntries(visible.map(c => [c.code, !allVisibleSelected])) }));

  const apply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await fetch('/api/classes/erp-sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          create: chosen.map(c => ({ code: c.code, department: department[c.code] })),
          applyRenames,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Sync failed');
      setResult(body);
      onSynced?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sync failed');
    } finally {
      setApplying(false);
    }
  };

  const nothingToDo = preview && chosen.length === 0 && (!applyRenames || preview.rename.length === 0);

  return (
    <>
      <button
        onClick={openPreview}
        className="inline-flex items-center gap-2 rounded-md border border-blue-600 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
      >
        <RefreshCw className="h-4 w-4" />
        Sync classes from ERP
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Sync classes from ERP</h2>
                <p className="text-sm text-slate-500">
                  Classes are matched by code. Nothing changes until you click Apply.
                  {preview?.receivedAt &&
                    ` Class list from the school server, received ${new Date(preview.receivedAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })}.`}
                </p>
              </div>
              <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-4">
              {loading && (
                <div className="py-12 text-center text-slate-500">
                  <Loader2 className="mx-auto h-6 w-6 animate-spin" />
                  <p className="mt-2 text-sm">Loading the ERP class list…</p>
                </div>
              )}

              {error && <p className="rounded-md bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

              {result && (
                <div className="rounded-md border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
                  Done: {result.created} classes created, {result.renamed} renamed, {result.unchanged} already matched.
                  {result.notInErp > 0 && ` ${result.notInErp} TAMS classes are not in the ERP (left as they are).`}
                </div>
              )}

              {preview && !loading && !result && (
                <>
                  {!preview.receivedAt ? (
                    <p className="rounded-md bg-amber-50 px-4 py-2 text-sm text-amber-800">
                      The school server hasn&apos;t sent the ERP class list yet. It will after its next sync; an admin can
                      press &ldquo;Sync now&rdquo; on the Students page to do it straight away.
                    </p>
                  ) : (
                    <p className="text-sm text-slate-600">
                      <strong>{preview.unchanged}</strong> TAMS classes already match the ERP.
                    </p>
                  )}

                  {/* New classes */}
                  <section>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold text-slate-800">
                        New classes ({chosen.length} of {visible.length} selected)
                      </h3>
                      <label className="flex items-center gap-2 text-sm text-slate-600">
                        <input type="checkbox" checked={onlyWithStudents} onChange={e => setOnlyWithStudents(e.target.checked)} />
                        Only classes with active students
                      </label>
                    </div>
                    {visible.length === 0 ? (
                      <p className="text-sm text-slate-500">No new active ERP classes to add.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-md border border-slate-200">
                        <table className="min-w-full divide-y divide-slate-200 text-sm">
                          <thead className="bg-slate-50">
                            <tr>
                              <th className="px-3 py-2 text-left">
                                <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} />
                              </th>
                              <th className="px-3 py-2 text-left font-semibold text-slate-700">Code</th>
                              <th className="px-3 py-2 text-left font-semibold text-slate-700">Name</th>
                              <th className="px-3 py-2 text-left font-semibold text-slate-700">Students</th>
                              <th className="px-3 py-2 text-left font-semibold text-slate-700">ERP department</th>
                              <th className="px-3 py-2 text-left font-semibold text-slate-700">TAMS department</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {visible.map(c => {
                              const needsDept = selected[c.code] && !department[c.code];
                              return (
                                <tr key={c.code} className={needsDept ? 'bg-amber-50' : undefined}>
                                  <td className="px-3 py-2">
                                    <input
                                      type="checkbox"
                                      checked={!!selected[c.code]}
                                      onChange={e => setSelected(p => ({ ...p, [c.code]: e.target.checked }))}
                                    />
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2 font-mono">{c.code}</td>
                                  <td className="px-3 py-2">
                                    {c.name}
                                    {c.programme && <div className="text-xs text-slate-500">{c.programme}</div>}
                                  </td>
                                  <td className="px-3 py-2">{c.activeStudents}</td>
                                  <td className="px-3 py-2 text-slate-500">{c.erpDepartment ?? '—'}</td>
                                  <td className="px-3 py-2">
                                    <select
                                      value={department[c.code] ?? ''}
                                      onChange={e => setDepartment(p => ({ ...p, [c.code]: e.target.value }))}
                                      className={`w-full rounded-md border px-2 py-1 text-sm ${needsDept ? 'border-amber-400' : 'border-slate-300'}`}
                                    >
                                      <option value="">Choose…</option>
                                      {preview.departments.map(d => <option key={d} value={d}>{d}</option>)}
                                    </select>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>

                  {/* Renames */}
                  {preview.rename.length > 0 && (
                    <section>
                      <label className="mb-2 flex items-center gap-2 font-semibold text-slate-800">
                        <input type="checkbox" checked={applyRenames} onChange={e => setApplyRenames(e.target.checked)} />
                        Update {preview.rename.length} class name{preview.rename.length !== 1 ? 's' : ''} to match the ERP
                      </label>
                      <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-slate-200 p-3 text-sm">
                        {preview.rename.map(r => (
                          <li key={r.id}>
                            <span className="font-mono">{r.code}</span>:{' '}
                            <span className="text-slate-500 line-through">{r.from}</span> → {r.to}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* Information only */}
                  {(preview.notActiveInErp.length > 0 || preview.notInErp.length > 0) && (
                    <section className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
                      <div className="mb-2 flex items-center gap-2 font-semibold">
                        <AlertTriangle className="h-4 w-4 text-amber-500" /> For your information (no changes made)
                      </div>
                      {preview.notActiveInErp.length > 0 && (
                        <p className="mb-1">
                          {preview.notActiveInErp.length} active TAMS class{preview.notActiveInErp.length !== 1 ? 'es are' : ' is'} no
                          longer active in the ERP:{' '}
                          {preview.notActiveInErp.slice(0, 10).map(c => `${c.code} (${c.erpStatus})`).join(', ')}
                          {preview.notActiveInErp.length > 10 && '…'}
                        </p>
                      )}
                      {preview.notInErp.length > 0 && (
                        <p>
                          {preview.notInErp.length} TAMS class{preview.notInErp.length !== 1 ? 'es are' : ' is'} not in the ERP at all:{' '}
                          {preview.notInErp.slice(0, 10).map(c => c.code).join(', ')}
                          {preview.notInErp.length > 10 && '…'}
                        </p>
                      )}
                    </section>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-6 py-4">
              <span className="text-sm text-amber-700">
                {!result && missingDept.length > 0 &&
                  `Choose a department for ${missingDept.length} selected class${missingDept.length !== 1 ? 'es' : ''}.`}
              </span>
              <div className="flex gap-2">
                <button onClick={() => setOpen(false)} className="rounded-md border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50">
                  {result ? 'Close' : 'Cancel'}
                </button>
                {!result && (
                  <button
                    onClick={apply}
                    disabled={!preview || applying || missingDept.length > 0 || !!nothingToDo}
                    className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {applying && <Loader2 className="h-4 w-4 animate-spin" />}
                    Apply
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}