// app/(dashboard)/students/page.tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Search, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { SyncStudentsButton } from '@/components/students/SyncStudentsButton';

type StudentStatus =
  | 'ACTIVE'
  | 'ON_HOLD'
  | 'ATTACHMENT'
  | 'DEFERRED'
  | 'COMPLETED'
  | 'DROPPED'
  | 'UNKNOWN';

interface Student {
  id: number;
  admnNo: string;
  fullName: string;
  erpClassCode: string | null;
  erpStatus: string | null;
  status: StudentStatus;
  lastSyncedAt: string;
}

interface StudentsResponse {
  data: Student[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface SyncRun {
  status: 'RUNNING' | 'SUCCESS' | 'FAILED';
  startedAt: string;
  finishedAt: string | null;
  fetched: number;
}

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'ON_HOLD', label: 'On hold' },
  { value: 'ATTACHMENT', label: 'Attachment' },
  { value: 'DEFERRED', label: 'Deferred' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'DROPPED', label: 'Dropped' },
  { value: '', label: 'All statuses' },
];

const STATUS_STYLES: Record<StudentStatus, string> = {
  ACTIVE: 'bg-green-100 text-green-800',
  ON_HOLD: 'bg-amber-100 text-amber-800',
  ATTACHMENT: 'bg-blue-100 text-blue-800',
  DEFERRED: 'bg-purple-100 text-purple-800',
  COMPLETED: 'bg-slate-100 text-slate-700',
  DROPPED: 'bg-red-100 text-red-800',
  UNKNOWN: 'bg-slate-100 text-slate-500',
};

const PAGE_SIZE = 50;

export default function StudentsPage() {
  const [isAdmin, setIsAdmin] = useState(false);
  const [lastSync, setLastSync] = useState<SyncRun | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [classCode, setClassCode] = useState('');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<StudentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Who is looking: only admins see the sync button.
  useEffect(() => {
    fetch('/api/auth/check', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setIsAdmin(data?.user?.role === 'admin'))
      .catch(() => setIsAdmin(false));
  }, []);

  const loadLastSync = useCallback(async () => {
    const res = await fetch('/api/students/sync', { credentials: 'include' });
    if (!res.ok) return;
    const data = await res.json();
    setLastSync(data.runs?.[0] ?? null);
  }, []);

  useEffect(() => {
    if (isAdmin) loadLastSync();
  }, [isAdmin, loadLastSync]);

  // Debounce the search box so we don't query on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (debouncedSearch) params.set('q', debouncedSearch);
      if (status) params.set('status', status);
      if (classCode.trim()) params.set('class', classCode.trim());

      const res = await fetch(`/api/students?${params}`, { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load students');
      setResult(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load students');
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch, status, classCode]);

  useEffect(() => {
    loadStudents();
  }, [loadStudents]);

  const handleSynced = () => {
    loadStudents();
    loadLastSync();
  };

  const from = result && result.total > 0 ? (result.page - 1) * result.pageSize + 1 : 0;
  const to = result ? Math.min(result.page * result.pageSize, result.total) : 0;

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Students</h1>
          <p className="text-sm text-slate-500">
            Student records are pulled from the institution ERP.
            {lastSync?.finishedAt && (
              <>
                {' '}Last synced{' '}
                {new Date(lastSync.finishedAt).toLocaleString('en-KE', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
                {lastSync.status === 'FAILED' && (
                  <span className="text-red-600"> (failed)</span>
                )}
                .
              </>
            )}
          </p>
        </div>
        {isAdmin && <SyncStudentsButton onSynced={handleSynced} />}
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 md:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or admission number"
            className="w-full rounded-md border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <input
          value={classCode}
          onChange={(e) => {
            setClassCode(e.target.value);
            setPage(1);
          }}
          placeholder="Class code e.g. DICT18S"
          className="rounded-md border border-slate-300 px-3 py-2 text-sm md:w-56 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm md:w-44 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50">
            <tr>
              <th className="px-4 py-3 text-left font-semibold text-slate-700">Adm. No.</th>
              <th className="px-4 py-3 text-left font-semibold text-slate-700">Name</th>
              <th className="px-4 py-3 text-left font-semibold text-slate-700">Class</th>
              <th className="px-4 py-3 text-left font-semibold text-slate-700">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                  <Loader2 className="mx-auto h-5 w-5 animate-spin" />
                </td>
              </tr>
            ) : error ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-red-600">
                  {error}
                </td>
              </tr>
            ) : !result || result.data.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                  {debouncedSearch || classCode || status
                    ? 'No students match these filters.'
                    : isAdmin
                      ? 'No students yet. Use "Sync students from ERP" to pull them in.'
                      : 'No students yet. Ask an administrator to sync students from the ERP.'}
                </td>
              </tr>
            ) : (
              result.data.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-slate-700">
                    {s.admnNo}
                  </td>
                  <td className="px-4 py-3 text-slate-900">{s.fullName}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                    {s.erpClassCode ?? '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[s.status]}`}
                      title={s.erpStatus ?? undefined}
                    >
                      {s.erpStatus ?? 'Unknown'}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {result && result.total > 0 && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Showing {from.toLocaleString()}–{to.toLocaleString()} of{' '}
            {result.total.toLocaleString()} students
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="inline-flex items-center rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-50 disabled:opacity-50"
            >
              <ChevronLeft className="mr-1 h-4 w-4" /> Previous
            </button>
            <span>
              Page {result.page} of {result.totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(result.totalPages, p + 1))}
              disabled={page >= result.totalPages || loading}
              className="inline-flex items-center rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-50 disabled:opacity-50"
            >
              Next <ChevronRight className="ml-1 h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}