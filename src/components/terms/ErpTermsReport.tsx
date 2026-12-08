// src/components/terms/ErpTermsReport.tsx
// Shows admins what the last ERP sync did with terms: which TAMS terms are
// linked to which ERP terms, what was created, and any differences to review.
// Place it on the Terms page:  <ErpTermsReport />
'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Link2, Plus } from 'lucide-react';

type Item = {
  erpName: string;
  starts: string;
  ends: string;
  position: 'previous' | 'current' | 'next';
  action: 'created' | 'linked' | 'already linked';
  tamsId: number;
  tamsName: string;
  differences: string[];
  activated: boolean;
};

type Data = {
  run: { status: 'RUNNING' | 'SUCCESS' | 'FAILED'; at: string; error: string | null } | null;
  report: { items: Item[]; duplicates: string[]; today: string } | null;
};

const fmt = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const POSITION: Record<Item['position'], string> = { previous: 'Previous', current: 'Current', next: 'Next' };

export function ErpTermsReport() {
  const [data, setData] = useState<Data | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    fetch('/api/erp/terms', { credentials: 'include' })
      .then(res => (res.ok ? res.json() : null))
      .then(setData)
      .catch(() => setData(null));
  }, []);

  if (!data?.run) return null; // ERP not connected, or not an admin

  const items = data.report?.items ?? [];
  const needsReview = items.filter(i => i.differences.length > 0).length + (data.report?.duplicates.length ?? 0);

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm"
      >
        <span className="flex items-center gap-2 font-medium text-slate-800">
          {data.run.status === 'FAILED' || needsReview ? (
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-green-600" />
          )}
          Terms from the ERP
          <span className="font-normal text-slate-500">
            {data.run.status === 'FAILED'
              ? '· last sync failed'
              : `· ${items.length} linked${needsReview ? `, ${needsReview} to review` : ''}`}
          </span>
        </span>
        {open ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
      </button>

      {open && (
        <div className="space-y-3 border-t border-slate-200 px-4 py-3 text-sm">
          {data.run.status === 'FAILED' && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              The last terms sync failed{data.run.error ? `: ${data.run.error}` : '.'}
            </p>
          )}

          {items.length > 0 && (
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-1 pr-4">ERP term</th>
                  <th className="py-1 pr-4">Dates (ERP)</th>
                  <th className="py-1 pr-4">TAMS term</th>
                  <th className="py-1">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map(i => (
                  <tr key={`${i.position}-${i.tamsId}`} className="align-top">
                    <td className="py-2 pr-4">
                      <div className="font-medium text-slate-900">{i.erpName}</div>
                      <div className="text-xs text-slate-500">{POSITION[i.position]}</div>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-4 text-slate-600">
                      {fmt(i.starts)} – {fmt(i.ends)}
                    </td>
                    <td className="py-2 pr-4">
                      <span className="inline-flex items-center gap-1 text-slate-800">
                        {i.action === 'created' ? <Plus className="h-3.5 w-3.5 text-green-600" /> : <Link2 className="h-3.5 w-3.5 text-slate-400" />}
                        {i.tamsName}
                      </span>
                      <div className="text-xs text-slate-500">
                        {i.action === 'created' ? 'Created from the ERP' : i.action === 'linked' ? 'Linked this sync' : 'Linked'}
                        {i.activated && ' · set as active'}
                      </div>
                    </td>
                    <td className="py-2 text-slate-700">
                      {i.differences.length === 0 ? (
                        <span className="text-slate-400">Matches</span>
                      ) : (
                        <ul className="space-y-0.5 text-amber-800">
                          {i.differences.map(d => <li key={d}>{d}</li>)}
                        </ul>
                      )}
                      {i.action === 'created' && !i.activated && (
                        <div className="text-xs text-slate-500">Inactive until you activate it</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {(data.report?.duplicates.length ?? 0) > 0 && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              These ERP terms have names that clash once spacing is ignored, so they were skipped. Rename one of each in
              the ERP: {data.report!.duplicates.join(', ')}
            </p>
          )}

          <p className="text-xs text-slate-500">
            Last synced {new Date(data.run.at).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })}.
            TAMS terms are linked, never changed; differences are listed for you to review.
          </p>
        </div>
      )}
    </div>
  );
}