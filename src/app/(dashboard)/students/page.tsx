// src/app/(dashboard)/students/page.tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Search, ChevronLeft, ChevronRight, Loader2, RefreshCw, AlertTriangle } from 'lucide-react';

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

interface ErpStatus {
  configured: boolean;
  bridge: { online: boolean; lastSeenAt: string | null; institution: string | null };
  running: boolean;
  pendingRequestAt: string | null;
  lastSuccessAt: string | null;
  lastAttempt: { at: string; ok: boolean; error: string | null } | null;
  needsDepartment: { code: string; name: string; activeStudents: number }[];
  syncHour: number;
}

const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;

/** "5 minutes ago", "3 hours ago", or a date for anything older than a day. */
function timeAgo(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' });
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
  const [erp, setErp] = useState<ErpStatus | null>(null);
  const [waitingSince, setWaitingSince] = useState<string | null>(null); // "Sync now" pressed at
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [classCode, setClassCode] = useState('');
  const [page, setPage] = useState(1);

  const [result, setResult] = useState<StudentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Who is looking: admins and timetable admins get "Sync now" and the class banner.
  useEffect(() => {
    fetch('/api/auth/check', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setIsAdmin(data?.user?.role === 'admin' || data?.user?.has_timetable_admin === true))
      .catch(() => setIsAdmin(false));
  }, []);

  const loadErpStatus = useCallback(async () => {
    const res = await fetch('/api/erp/auto-sync', { credentials: 'include' });
    if (res.ok) setErp(await res.json());
  }, []);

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

  // Status on every visit (the sync itself runs from the school server, daily)
  useEffect(() => {
    loadErpStatus();
  }, [loadErpStatus]);

  /** "Sync now": ask the school server to sync at its next check-in (within ~2 minutes). */
  const syncNow = async () => {
    setSyncMessage(null);
    const res = await fetch('/api/erp/auto-sync', { method: 'POST', credentials: 'include' });
    if (!res.ok) {
      setSyncMessage('Could not request a sync. Please try again.');
      return;
    }
    setWaitingSince(new Date().toISOString());
  };

  // While waiting, check every 10 seconds until a sync newer than the click has finished
  useEffect(() => {
    if (!waitingSince) return;
    const startedWaiting = new Date(waitingSince).getTime();

    const tick = async () => {
      const res = await fetch('/api/erp/auto-sync', { credentials: 'include' });
      if (!res.ok) return;
      const s: ErpStatus = await res.json();
      setErp(s);

      const finished = s.lastAttempt && new Date(s.lastAttempt.at).getTime() > startedWaiting && !s.running;
      if (finished) {
        setWaitingSince(null);
        setSyncMessage(
          s.lastAttempt!.ok
            ? 'Up to date with the ERP.'
            : "The school server couldn't read the ERP. Students already in TAMS are unaffected."
        );
        loadStudents();
      } else if (Date.now() - startedWaiting > 6 * 60_000) {
        setWaitingSince(null);
        setSyncMessage(
          s.bridge.online
            ? 'The sync is taking longer than usual. This page will show the result when it finishes.'
            : "The school server hasn't checked in, so the sync will run when it's back online."
        );
      }
    };

    const t = setInterval(tick, 10_000);
    return () => clearInterval(t);
  }, [waitingSince, loadStudents]);

  const busy = !!waitingSince || !!erp?.running;

  const from = result && result.total > 0 ? (result.page - 1) * result.pageSize + 1 : 0;
  const to = result ? Math.min(result.page * result.pageSize, result.total) : 0;

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Students</h1>
          <p className="flex items-center gap-2 text-sm text-slate-500">
            {erp?.running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Updating from the ERP…
              </>
            ) : waitingSince ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Waiting for the school server to start the update…
              </>
            ) : erp && !erp.configured ? (
              'The ERP connection has not been set up yet.'
            ) : erp?.lastSuccessAt ? (
              `Updated from the ERP ${timeAgo(erp.lastSuccessAt)}. Updates daily at ${hourLabel(erp.syncHour)}.`
            ) : (
              'Students are brought in from the institution ERP automatically.'
            )}
          </p>
        </div>
        {isAdmin && erp?.configured && (
          <button
            onClick={syncNow}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            Sync now
          </button>
        )}
      </div>

      {syncMessage && (
        <p className="rounded-md border border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-700">{syncMessage}</p>
      )}

      {isAdmin && erp?.configured && !erp.bridge.online && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {erp.bridge.lastSeenAt
            ? `The school server last checked in ${timeAgo(erp.bridge.lastSeenAt)}. It may be switched off or offline; updates will resume when it's back.`
            : "The school server hasn't connected yet. Install the TAMS Bridge on the ERP server to start updates."}
        </p>
      )}

      {isAdmin && erp?.bridge.online && erp.lastAttempt && !erp.lastAttempt.ok && !busy && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          The last update ({timeAgo(erp.lastAttempt.at)}) couldn&apos;t read the ERP. It will try again
          automatically; students already here are unaffected.
          {erp.lastAttempt.error && <span className="block text-xs text-amber-700">Details: {erp.lastAttempt.error}</span>}
        </p>
      )}

      {isAdmin && erp && erp.needsDepartment.length > 0 && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 md:flex-row md:items-center md:justify-between">
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
            {erp.needsDepartment.length} new class{erp.needsDepartment.length === 1 ? '' : 'es'} from the ERP need
            {erp.needsDepartment.length === 1 ? 's' : ''} a department before{' '}
            {erp.needsDepartment.reduce((n, c) => n + c.activeStudents, 0).toLocaleString()} students can be tracked:{' '}
            {erp.needsDepartment.slice(0, 5).map(c => c.code).join(', ')}
            {erp.needsDepartment.length > 5 && '…'}
          </span>
          <Link href="/classes" className="whitespace-nowrap font-medium text-blue-700 hover:underline">
            Review classes →
          </Link>
        </div>
      )}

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
                      ? 'No students yet. Click "Sync now" to bring them in from the ERP.'
                      : 'No students yet. They will appear once the ERP connection is set up.'}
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