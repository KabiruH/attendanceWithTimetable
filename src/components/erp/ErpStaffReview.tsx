// src/components/erp/ErpStaffReview.tsx
// Admin review of ERP staff vs TAMS users: add, link, update, deactivate.
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Search, UserPlus, Link2, RefreshCw } from 'lucide-react';

type Review = {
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

type Tab = 'erpOnly' | 'differences' | 'tamsOnly';

export function ErpStaffReview() {
  const [data, setData] = useState<Review | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('erpOnly');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [linking, setLinking] = useState<number | null>(null); // TAMS user being linked

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch('/api/erp/staff', { credentials: 'include' });
    setData(res.ok ? await res.json() : null);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key);
    setMessage(null);
    try {
      const res = await fetch('/api/erp/staff', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const out = await res.json();
      setMessage({ ok: res.ok, text: res.ok ? out.message : out.error });
      if (res.ok) await load();
    } finally {
      setBusy(null);
      setLinking(null);
    }
  };

  const match = useCallback(
    (...fields: (string | null | undefined)[]) => !q || fields.some(f => (f ?? '').toLowerCase().includes(q.toLowerCase())),
    [q]
  );

  const erpOnly = useMemo(() => (data?.erpOnly ?? []).filter(e => match(e.name, e.empNo, e.idNo, e.department)), [data, match]);
  const differences = useMemo(() => (data?.differences ?? []).filter(d => match(d.tamsName, d.erpName, d.empNo)), [data, match]);
  const tamsOnly = useMemo(() => (data?.tamsOnly ?? []).filter(u => match(u.name, u.idNumber, u.department)), [data, match]);

  if (loading && !data) return <div className="py-8 text-center text-slate-500"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>;
  if (!data || !data.receivedAt) {
    return <p className="text-sm text-slate-500">The school server hasn&apos;t sent the ERP staff list yet. It will at the next sync.</p>;
  }

  const addable = data.erpOnly.filter(e => !e.problem).length;
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'erpOnly', label: 'In ERP, not in TAMS', count: data.counts.erpOnly },
    { id: 'differences', label: 'Differences', count: data.counts.differences },
    { id: 'tamsOnly', label: 'In TAMS, not in ERP', count: data.counts.tamsOnly },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-slate-600">
          {data.counts.linked} of {data.counts.erpStaff} ERP staff are linked to TAMS users.
        </p>
        <label className="flex items-center gap-2 text-slate-700">
          <input
            type="checkbox"
            checked={data.autoAdd}
            disabled={busy === 'autoAdd'}
            onChange={e => act('autoAdd', { action: 'autoAdd', value: e.target.checked })}
          />
          Add new ERP staff to TAMS automatically
        </label>
      </div>

      {message && (
        <p className={`rounded-md px-3 py-2 text-sm ${message.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>{message.text}</p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200">
        {tabs.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.id ? 'border-blue-600 font-semibold text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
          >
            {t.label} <span className="ml-1 rounded-full bg-slate-100 px-2 text-xs text-slate-700">{t.count}</span>
          </button>
        ))}
        <div className="relative ml-auto mb-1">
          <Search className="absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search"
            className="rounded-md border border-slate-300 py-1.5 pl-8 pr-2 text-sm" />
        </div>
      </div>

      {tab === 'erpOnly' && (
        <div className="space-y-2">
          {addable > 0 && (
            <button
              onClick={() => act('addAll', { action: 'addAll' })}
              disabled={!!busy}
              className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {busy === 'addAll' ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
              Add all {addable} to TAMS
            </button>
          )}
          <Table empty="Every active ERP staff member is in TAMS." rows={erpOnly.length}>
            <thead><Tr head cells={['Staff No.', 'Name', 'ID number', 'Department', '']} /></thead>
            <tbody>
              {erpOnly.map(e => (
                <tr key={e.empNo} className="border-t border-slate-100">
                  <Td mono>{e.empNo}</Td><Td>{e.name}</Td><Td mono>{e.idNo ?? '—'}</Td><Td>{e.department ?? '—'}</Td>
                  <Td>
                    {e.problem ? (
                      <span className="text-xs text-amber-700">{e.problem}</span>
                    ) : (
                      <SmallButton busy={busy === `add-${e.empNo}`} onClick={() => act(`add-${e.empNo}`, { action: 'add', empNo: e.empNo })}>
                        Add
                      </SmallButton>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      {tab === 'differences' && (
        <Table empty="Linked staff match the ERP." rows={differences.length}>
          <thead><Tr head cells={['Staff No.', 'In TAMS', 'In the ERP', '']} /></thead>
          <tbody>
            {differences.map(d => (
              <tr key={d.empNo} className="border-t border-slate-100 align-top">
                <Td mono>{d.empNo}</Td>
                <Td>
                  <div>{d.tamsName}</div>
                  <div className="text-xs text-slate-500">{d.tamsDepartment ?? 'No department'}</div>
                </Td>
                <Td>
                  <div className={d.issues.includes('name') ? 'text-amber-800' : ''}>{d.erpName}</div>
                  <div className={`text-xs ${d.issues.includes('department') ? 'text-amber-800' : 'text-slate-500'}`}>{d.erpDepartment ?? '—'}</div>
                  {d.issues.includes('terminated') && <div className="text-xs font-medium text-red-700">Terminated in the ERP</div>}
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {d.issues.includes('name') && (
                      <SmallButton busy={busy === `name-${d.empNo}`} onClick={() => act(`name-${d.empNo}`, { action: 'update', empNo: d.empNo, field: 'name' })}>Use ERP name</SmallButton>
                    )}
                    {d.issues.includes('department') && (
                      <SmallButton busy={busy === `dep-${d.empNo}`} onClick={() => act(`dep-${d.empNo}`, { action: 'update', empNo: d.empNo, field: 'department' })}>Use ERP department</SmallButton>
                    )}
                    {d.issues.includes('terminated') && (
                      <SmallButton danger busy={busy === `off-${d.empNo}`} onClick={() => act(`off-${d.empNo}`, { action: 'deactivate', empNo: d.empNo })}>Deactivate</SmallButton>
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {tab === 'tamsOnly' && (
        <Table empty="Every active TAMS user is linked to the ERP." rows={tamsOnly.length}>
          <thead><Tr head cells={['Name', 'ID number', 'Department', '']} /></thead>
          <tbody>
            {tamsOnly.map(u => (
              <tr key={u.userId} className="border-t border-slate-100">
                <Td>{u.name}</Td><Td mono>{u.idNumber}</Td><Td>{u.department ?? '—'}</Td>
                <Td>
                  {linking === u.userId ? (
                    <select
                      autoFocus
                      defaultValue=""
                      onChange={e => e.target.value && act(`link-${u.userId}`, { action: 'link', empNo: e.target.value, userId: u.userId })}
                      onBlur={() => setLinking(null)}
                      className="max-w-[16rem] rounded-md border border-slate-300 px-2 py-1 text-sm"
                    >
                      <option value="">Choose the ERP staff member…</option>
                      {data.erpOnly.map(e => (
                        <option key={e.empNo} value={e.empNo}>{e.name} ({e.empNo})</option>
                      ))}
                    </select>
                  ) : (
                    <SmallButton busy={busy === `link-${u.userId}`} onClick={() => setLinking(u.userId)}>
                      <Link2 className="h-3.5 w-3.5" /> Link to ERP staff
                    </SmallButton>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <button onClick={load} className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-700">
        <RefreshCw className="h-3 w-3" /> Refresh · ERP list received {new Date(data.receivedAt).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' })}
      </button>
    </div>
  );
}

function Table({ children, empty, rows }: { children: React.ReactNode; empty: string; rows: number }) {
  if (!rows) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <div className="max-h-[28rem] overflow-auto rounded-md border border-slate-200">
      <table className="min-w-full text-sm">{children}</table>
    </div>
  );
}

function Tr({ cells, head }: { cells: string[]; head?: boolean }) {
  return (
    <tr className={head ? 'sticky top-0 bg-slate-50' : ''}>
      {cells.map((c, i) => <th key={i} className="whitespace-nowrap px-3 py-2 text-left font-semibold text-slate-700">{c}</th>)}
    </tr>
  );
}

function Td({ children, mono }: { children: React.ReactNode; mono?: boolean }) {
  return <td className={`px-3 py-2 text-slate-800 ${mono ? 'font-mono text-xs' : ''}`}>{children}</td>;
}

function SmallButton({ children, onClick, busy, danger }: { children: React.ReactNode; onClick: () => void; busy?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium disabled:opacity-60 ${
        danger ? 'border-red-300 text-red-700 hover:bg-red-50' : 'border-slate-300 text-slate-700 hover:bg-slate-50'
      }`}
    >
      {busy && <Loader2 className="h-3 w-3 animate-spin" />}
      {children}
    </button>
  );
}