// app/(dashboard)/students/attendance/page.tsx
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Download, Loader2, Search, X } from 'lucide-react';

// ── Types (mirror lib/students/attendance-report.ts) ─────────────────────────
type Counts = {
  scheduled: number;
  held: number;
  attended: number;
  missed: number;
  notHeld: number;
  rate: number | null;
};

type Row =
  | ({ kind: 'department'; department: string; classes: number; students: number; belowThreshold: number } & Counts)
  | ({ kind: 'class'; classId: number; className: string; classCode: string; department: string; students: number; belowThreshold: number } & Counts)
  | ({ kind: 'student'; studentId: number; admnNo: string; name: string; classCode: string | null } & Counts)
  | { kind: 'lesson'; date: string; start: string; subject: string; trainer: string; status: 'Attended' | 'Missed' | 'Not held'; checkedInAt: string | null };

type Report = {
  level: 'institution' | 'department' | 'class' | 'student';
  period: { from: string; to: string };
  threshold: number;
  student: { id: number; admnNo: string; name: string; classCode: string | null } | null;
  summary: Counts & { students: number; belowThreshold: number; unmatchedStudents: number };
  rows: Row[];
  options: {
    departments: string[];
    classes: { id: number; name: string; code: string; department: string }[];
  };
};

type StudentHit = { id: number; admnNo: string; fullName: string; erpClassCode: string | null };

// ── Helpers ──────────────────────────────────────────────────────────────────
const todayEAT = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() + 3 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);
const pct = (r: number | null) => (r === null ? '—' : `${r.toFixed(1)}%`);
const rateColour = (r: number | null, t: number) =>
  r === null ? 'text-slate-400' : r < t ? 'text-red-600 font-semibold' : r < t + 10 ? 'text-amber-600' : 'text-green-700';
const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const LEVEL_TITLE: Record<Report['level'], string> = {
  institution: 'By department',
  department: 'By class',
  class: 'By student',
  student: 'Lesson by lesson',
};

export default function StudentAttendancePage() {
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(todayEAT());
  const [department, setDepartment] = useState('');
  const [classId, setClassId] = useState<number | ''>('');
  const [student, setStudent] = useState<StudentHit | null>(null);
  const [threshold] = useState(75);

  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Student search
  const [studentQuery, setStudentQuery] = useState('');
  const [hits, setHits] = useState<StudentHit[]>([]);
  const [showHits, setShowHits] = useState(false);
  const searchBox = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ from, to, threshold: String(threshold) });
      if (student) params.set('student_id', String(student.id));
      else if (classId) params.set('class_id', String(classId));
      else if (department) params.set('department', department);

      const res = await fetch(`/api/students/attendance?${params}`, { credentials: 'include' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Failed to load attendance');
      setReport(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load attendance');
    } finally {
      setLoading(false);
    }
  }, [from, to, department, classId, student, threshold]);

  useEffect(() => {
    load();
  }, [load]);

  // Debounced student search against the existing students API
  useEffect(() => {
    const q = studentQuery.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/students?q=${encodeURIComponent(q)}&pageSize=10`, { credentials: 'include' });
      if (res.ok) {
        const body = await res.json();
        setHits(body.data ?? []);
        setShowHits(true);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [studentQuery]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (searchBox.current && !searchBox.current.contains(e.target as Node)) setShowHits(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const classOptions = useMemo(
    () => (report?.options.classes ?? []).filter(c => !department || c.department === department),
    [report, department]
  );

  // ── Drill-down ────────────────────────────────────────────────────────────
  const drill = (row: Row) => {
    if (row.kind === 'department') setDepartment(row.department);
    if (row.kind === 'class') {
      setDepartment(row.department);
      setClassId(row.classId);
    }
    if (row.kind === 'student') {
      setStudent({ id: row.studentId, admnNo: row.admnNo, fullName: row.name, erpClassCode: row.classCode });
    }
  };

  const clearStudent = () => {
    setStudent(null);
    setStudentQuery('');
  };

  // ── Breadcrumb ────────────────────────────────────────────────────────────
  const selectedClass = report?.options.classes.find(c => c.id === classId);
  const crumbs = [
    { label: 'All departments', onClick: () => { setDepartment(''); setClassId(''); clearStudent(); } },
    ...(department ? [{ label: department, onClick: () => { setClassId(''); clearStudent(); } }] : []),
    ...(selectedClass ? [{ label: selectedClass.name, onClick: () => clearStudent() }] : []),
    ...(student ? [{ label: `${student.fullName} (${student.admnNo})`, onClick: () => {} }] : []),
  ];

  // ── PDF ───────────────────────────────────────────────────────────────────
  const exportPdf = async () => {
    if (!report) return;
    setExporting(true);
    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();

      doc.setFontSize(16);
      doc.text('Student Class Attendance Report', 40, 40);
      doc.setFontSize(10);
      doc.setTextColor(90);
      const scope = crumbs.map(c => c.label).join('  >  ');
      doc.text(`Scope: ${scope}`, 40, 60);
      doc.text(`Period: ${fmtDate(report.period.from)} to ${fmtDate(report.period.to)}`, 40, 74);
      doc.text(
        `Generated: ${new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', dateStyle: 'medium', timeStyle: 'short' })}`,
        pageWidth - 40, 40, { align: 'right' }
      );

      const s = report.summary;
      doc.setTextColor(30);
      doc.text(
        `Attendance rate: ${pct(s.rate)}    Lessons scheduled: ${s.scheduled}    Held: ${s.held}    Attended: ${s.attended}    Missed: ${s.missed}    Not held: ${s.notHeld}` +
          (report.level !== 'student' ? `    Students: ${s.students}    Below ${report.threshold}%: ${s.belowThreshold}` : ''),
        40, 94
      );

      const { head, body } = tableData(report);
      autoTable(doc, {
        head: [head],
        body,
        startY: 110,
        styles: { fontSize: 9, cellPadding: 4 },
        headStyles: { fillColor: [37, 99, 235] },
        alternateRowStyles: { fillColor: [245, 247, 250] },
        margin: { left: 40, right: 40 },
        didDrawPage: () => {
          const h = doc.internal.pageSize.getHeight();
          doc.setFontSize(8);
          doc.setTextColor(120);
          doc.text(
            'Rate = lessons attended ÷ lessons scheduled. "Not held" = the trainer did not open the lesson, so students could not check in.',
            40, h - 20
          );
          doc.text(`Page ${doc.getNumberOfPages()}`, pageWidth - 40, h - 20, { align: 'right' });
        },
      });

      const name = (student ? student.admnNo.replace(/[^\w-]+/g, '-') : selectedClass?.code || department || 'all')
        .replace(/[^\w-]+/g, '-');
      doc.save(`student-attendance-${name}-${report.period.from}-to-${report.period.to}.pdf`);
    } finally {
      setExporting(false);
    }
  };

  const s = report?.summary;

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Student Attendance</h1>
          <p className="text-sm text-slate-500">
            Class attendance against the timetable. A lesson counts once the trainer opens it.
          </p>
        </div>
        <button
          onClick={exportPdf}
          disabled={!report || loading || exporting}
          className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          Download PDF
        </button>
      </div>

      {/* Filters */}
      <div className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4 md:grid-cols-5">
        <label className="text-xs font-medium text-slate-600">
          From
          <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-medium text-slate-600">
          To
          <input type="date" value={to} min={from} max={todayEAT()} onChange={e => setTo(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Department
          <select value={department}
            onChange={e => { setDepartment(e.target.value); setClassId(''); clearStudent(); }}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
            <option value="">All departments</option>
            {report?.options.departments.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          Class
          <select value={classId}
            onChange={e => { setClassId(e.target.value ? Number(e.target.value) : ''); clearStudent(); }}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
            <option value="">All classes</option>
            {classOptions.map(c => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}
          </select>
        </label>
        <div className="relative text-xs font-medium text-slate-600" ref={searchBox}>
          Student
          {student ? (
            <div className="mt-1 flex items-center justify-between rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900">
              <span className="truncate">{student.fullName}</span>
              <button onClick={clearStudent} className="ml-2 text-blue-700 hover:text-blue-900"><X className="h-4 w-4" /></button>
            </div>
          ) : (
            <div className="relative mt-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={studentQuery} onChange={e => setStudentQuery(e.target.value)}
                onFocus={() => hits.length && setShowHits(true)}
                placeholder="Name or Adm. No."
                className="w-full rounded-md border border-slate-300 py-2 pl-9 pr-3 text-sm font-normal" />
            </div>
          )}
          {showHits && !student && hits.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-md border border-slate-200 bg-white shadow-lg">
              {hits.map(h => (
                <li key={h.id}>
                  <button
                    onClick={() => { setStudent(h); setShowHits(false); }}
                    className="w-full px-3 py-2 text-left text-sm font-normal hover:bg-slate-50"
                  >
                    <div className="text-slate-900">{h.fullName}</div>
                    <div className="text-xs text-slate-500">{h.admnNo} · {h.erpClassCode ?? 'No class'}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Breadcrumb */}
      <nav className="flex flex-wrap items-center gap-1 text-sm">
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="h-4 w-4 text-slate-400" />}
            <button onClick={c.onClick} disabled={i === crumbs.length - 1}
              className={i === crumbs.length - 1 ? 'font-semibold text-slate-900' : 'text-blue-600 hover:underline'}>
              {c.label}
            </button>
          </span>
        ))}
      </nav>

      {/* Summary */}
      {s && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Attendance rate" value={pct(s.rate)} valueClass={rateColour(s.rate, report!.threshold)}
            hint={`${s.attended.toLocaleString()} of ${s.scheduled.toLocaleString()} lessons`} />
          <Stat label="Lessons held" value={s.held.toLocaleString()} hint={`${s.notHeld.toLocaleString()} not held`} />
          <Stat label="Missed" value={s.missed.toLocaleString()} hint="Held, student did not check in" />
          {report!.level === 'student' ? (
            <Stat label="Class" value={report!.student?.classCode ?? '—'} hint={report!.student?.admnNo ?? ''} />
          ) : (
            <Stat label="Students" value={s.students.toLocaleString()} hint="Active, in scope" />
          )}
          {report!.level !== 'student' && (
            <Stat label={`Below ${report!.threshold}%`} value={s.belowThreshold.toLocaleString()}
              valueClass={s.belowThreshold ? 'text-red-600' : undefined} hint="Students at risk" />
          )}
        </div>
      )}

      {report && report.level === 'institution' && report.summary.unmatchedStudents > 0 && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {report.summary.unmatchedStudents.toLocaleString()} active students are in ERP classes that don&apos;t match
          any TAMS class code, so they aren&apos;t counted here.
        </p>
      )}

      {/* Table */}
      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700">
          {report ? LEVEL_TITLE[report.level] : 'Loading'}
        </div>
        <div className="overflow-x-auto">
          {loading ? (
            <div className="py-12 text-center text-slate-500"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
          ) : error ? (
            <div className="py-12 text-center text-red-600">{error}</div>
          ) : !report || report.rows.length === 0 ? (
            <div className="py-12 text-center text-slate-500">No timetabled lessons in this period.</div>
          ) : (
            <ReportTable report={report} onDrill={drill} />
          )}
        </div>
      </div>
    </div>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────────
function Stat({ label, value, hint, valueClass }: { label: string; value: string; hint?: string; valueClass?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-bold text-slate-900 ${valueClass ?? ''}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** Same columns for the screen table and the PDF. */
function tableData(report: Report): { head: string[]; body: string[][] } {
  const countCols = (r: Counts) => [
    String(r.scheduled), String(r.held), String(r.attended), String(r.missed), String(r.notHeld), pct(r.rate),
  ];
  const countHead = ['Scheduled', 'Held', 'Attended', 'Missed', 'Not held', 'Rate'];

  switch (report.level) {
    case 'institution':
      return {
        head: ['Department', 'Classes', 'Students', ...countHead, `Below ${report.threshold}%`],
        body: report.rows.flatMap(r => r.kind === 'department'
          ? [[r.department, String(r.classes), String(r.students), ...countCols(r), String(r.belowThreshold)]] : []),
      };
    case 'department':
      return {
        head: ['Class', 'Code', 'Students', ...countHead, `Below ${report.threshold}%`],
        body: report.rows.flatMap(r => r.kind === 'class'
          ? [[r.className, r.classCode, String(r.students), ...countCols(r), String(r.belowThreshold)]] : []),
      };
    case 'class':
      return {
        head: ['Adm. No.', 'Name', ...countHead],
        body: report.rows.flatMap(r => r.kind === 'student' ? [[r.admnNo, r.name, ...countCols(r)]] : []),
      };
    case 'student':
      return {
        head: ['Date', 'Time', 'Subject', 'Trainer', 'Status', 'Checked in'],
        body: report.rows.flatMap(r => r.kind === 'lesson'
          ? [[fmtDate(r.date), r.start, r.subject, r.trainer, r.status, r.checkedInAt ?? '—']] : []),
      };
  }
}

function ReportTable({ report, onDrill }: { report: Report; onDrill: (r: Row) => void }) {
  const { head, body } = tableData(report);
  const drillable = report.level !== 'student';
  const rateCol = head.indexOf('Rate');
  const statusCol = head.indexOf('Status');

  const statusClass = (v: string) =>
    v === 'Attended' ? 'bg-green-100 text-green-800' : v === 'Missed' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-600';

  return (
    <table className="min-w-full divide-y divide-slate-200 text-sm">
      <thead className="bg-slate-50">
        <tr>
          {head.map(h => (
            <th key={h} className="whitespace-nowrap px-4 py-3 text-left font-semibold text-slate-700">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {body.map((cells, i) => {
          const row = report.rows[i];
          const rate = 'rate' in row ? row.rate : null;
          return (
            <tr key={i} onClick={drillable ? () => onDrill(row) : undefined}
              className={drillable ? 'cursor-pointer hover:bg-blue-50' : 'hover:bg-slate-50'}>
              {cells.map((c, j) => (
                <td key={j} className="whitespace-nowrap px-4 py-3 text-slate-700">
                  {j === rateCol ? (
                    <span className={rateColour(rate, report.threshold)}>{c}</span>
                  ) : j === statusCol ? (
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(c)}`}>{c}</span>
                  ) : c}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}