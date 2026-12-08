import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDownUp, Download, TriangleExclamationPoint } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { DailyChart, Legend, ThinBar, statusParts } from '../components/charts';
import { Avatar, CardHeader, ErrorNote, PageHeader, Segmented, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import { addDays, fmtDate, fmtDayMonth, pct, plural, todayKey } from '../lib/format';
import { STATUS } from '../lib/status';
import type { Report, Status } from '../lib/types';

type Preset = '7' | '30' | 'month' | 'custom';
const ATTENTION = 0.75;

function rangeFor(preset: Preset, today: string, custom: { from: string; to: string }) {
  if (preset === '7') return { from: addDays(today, -6), to: today };
  if (preset === '30') return { from: addDays(today, -29), to: today };
  if (preset === 'month') return { from: `${today.slice(0, 8)}01`, to: today };
  return custom;
}

export function Reports() {
  const today = todayKey();
  const [preset, setPreset] = useState<Preset>('7');
  const [custom, setCustom] = useState({ from: addDays(today, -13), to: today });
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [sort, setSort] = useState<'rate' | 'name'>('rate');
  const { from, to } = rangeFor(preset, today, custom);
  const q = useQuery({
    queryKey: ['reports', from, to],
    queryFn: () => api.get<Report>(`/v1/admin/reports?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  });

  const filters = (
    <div className="mb-6 flex flex-col gap-3 md:flex-row md:items-center">
      <Segmented
        value={preset}
        onChange={setPreset}
        options={[
          { value: '7', label: 'Last 7 days' },
          { value: '30', label: 'Last 30 days' },
          { value: 'month', label: 'This month' },
          { value: 'custom', label: 'Custom' },
        ]}
      />
      {preset === 'custom' && (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <input type="date" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))} className="h-10 rounded-xl border border-black/10 bg-white px-3 text-ink" aria-label="From" />
          to
          <input type="date" value={custom.to} min={custom.from} max={today} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))} className="h-10 rounded-xl border border-black/10 bg-white px-3 text-ink" aria-label="To" />
        </div>
      )}
    </div>
  );

  if (q.isPending)
    return (
      <>
        <PageHeader title="Reports" />
        {filters}
        <Spinner />
      </>
    );
  if (q.isError) return <ErrorNote error={q.error} />;
  const r = q.data;
  const classDays = r.days.filter((d) => d.total - d.off > 0);
  const avgIn = classDays.length ? Math.round(classDays.reduce((s, d) => s + d.present + d.late, 0) / classDays.length) : 0;
  const attention = r.students.filter((s) => s.rate != null && s.rate < ATTENTION);
  const students = [...r.students].sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : (a.rate ?? 2) - (b.rate ?? 2) || a.name.localeCompare(b.name)));

  return (
    <div className={cx('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <PageHeader
        title="Reports"
        subtitle={`${fmtDate(r.from)} – ${fmtDate(r.to)}`}
        actions={
          <a
            href={`/api/v1/admin/reports/export.csv?from=${from}&to=${to}`}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-ink px-4 text-sm font-medium text-white shadow-sm hover:bg-black"
          >
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
        }
      />
      {filters}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <section className="card p-6">
          <p className="text-sm font-medium text-ink-2">Attendance rate</p>
          <p className="mt-2 text-[64px] leading-none font-semibold tracking-tight text-ink">{pct(r.overall.rate)}</p>
          <p className="mt-3 text-sm text-ink-2">
            {plural(classDays.length, 'class day')} · {plural(r.students.length, 'student')} · present and late both count, partial does not
          </p>
          <dl className="mt-6 grid grid-cols-2 gap-3">
            <Stat label="Average in per day" value={avgIn} />
            <Stat label="Late arrivals" value={r.overall.late} status="late" />
            <Stat label="Absences" value={r.overall.absent} status="absent" />
            {r.overall.partial > 0 && <Stat label="Partial days (left early)" value={r.overall.partial} status="partial" />}
            <Stat label="Excused days" value={r.overall.excused} status="excused" />
          </dl>
        </section>

        <section className="card lg:col-span-2">
          <CardHeader
            title="Day by day"
            subtitle="Students per day, by status. Hover a day for the numbers."
            actions={
              <Segmented
                value={view}
                onChange={setView}
                options={[
                  { value: 'chart', label: 'Chart' },
                  { value: 'table', label: 'Table' },
                ]}
              />
            }
          />
          <div className="px-5 pt-4 pb-5">
            {view === 'chart' ? (
              <>
                <Legend items={(['present', 'late', 'partial', 'excused', 'absent', 'pending'] as Status[]).filter((s) => r.overall[s as 'present'] > 0).map((s) => ({ label: STATUS[s].label, color: STATUS[s].color }))} />
                <div className="mt-2">
                  <DailyChart days={r.days} />
                </div>
              </>
            ) : (
              <div className="max-h-[300px] overflow-y-auto rounded-xl border border-line">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-[#fafafa] text-left text-xs text-ink-2">
                    <tr>
                      <th className="px-3 py-2 font-medium">Day</th>
                      {(['present', 'late', 'partial', 'absent', 'excused'] as const).map((s) => (
                        <th key={s} className="px-3 py-2 text-right font-medium">
                          {STATUS[s].label}
                        </th>
                      ))}
                      <th className="px-3 py-2 text-right font-medium">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="tnum">
                    {r.days.map((d) => (
                      <tr key={d.date} className="border-t border-line">
                        <td className="px-3 py-1.5">{fmtDate(d.date)}</td>
                        <td className="px-3 py-1.5 text-right">{d.present}</td>
                        <td className="px-3 py-1.5 text-right">{d.late}</td>
                        <td className="px-3 py-1.5 text-right">{d.partial}</td>
                        <td className="px-3 py-1.5 text-right">{d.absent}</td>
                        <td className="px-3 py-1.5 text-right">{d.excused}</td>
                        <td className="px-3 py-1.5 text-right font-medium">{d.total - d.off > 0 ? pct(d.rate) : 'No class'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="card mt-5 overflow-hidden">
        <CardHeader
          title="Students"
          subtitle={
            attention.length > 0
              ? `${plural(attention.length, 'student')} below ${Math.round(ATTENTION * 100)}% attendance, shown first`
              : `Everyone is at ${Math.round(ATTENTION * 100)}% or above`
          }
        />
        <div className="relative mt-4 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-y border-line bg-[#fafafa] text-left text-xs text-ink-2">
              <tr>
                <th className="px-5 py-2.5 font-medium">
                  <button onClick={() => setSort('name')} className={cx('inline-flex items-center gap-1 hover:text-ink', sort === 'name' && 'text-ink')}>
                    Student <ArrowDownUp className="size-3" aria-hidden />
                  </button>
                </th>
                <th className="w-[34%] px-5 py-2.5 font-medium">
                  <button onClick={() => setSort('rate')} className={cx('inline-flex items-center gap-1 hover:text-ink', sort === 'rate' && 'text-ink')}>
                    Attendance <ArrowDownUp className="size-3" aria-hidden />
                  </button>
                </th>
                {(['present', 'late', 'partial', 'absent', 'excused'] as const).map((s) => (
                  <th key={s} className="px-3 py-2.5 text-right font-medium">
                    {STATUS[s].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {students.map((s) => {
                const low = s.rate != null && s.rate < ATTENTION;
                return (
                  <tr key={s.studentId} className="border-b border-line last:border-0 hover:bg-black/[0.015]">
                    <td className="px-5 py-2.5">
                      <Link to={`/students/${s.studentId}`} className="flex items-center gap-3">
                        <Avatar name={s.name} size={32} />
                        <span className="min-w-0">
                          <span className="block truncate font-semibold text-ink hover:underline">{s.name}</span>
                          <span className="block truncate text-xs text-ink-2">{s.program}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="w-11 text-right font-semibold text-ink tnum">{pct(s.rate)}</span>
                        <div className="flex-1">
                          <ThinBar parts={statusParts(s, ['present', 'late', 'partial', 'excused', 'absent', 'pending'])} label={`${s.name} attendance`} />
                        </div>
                        {low && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-bad-text">
                            <TriangleExclamationPoint className="size-3" aria-hidden /> Low
                          </span>
                        )}
                      </div>
                    </td>
                    {(['present', 'late', 'partial', 'absent', 'excused'] as const).map((k) => (
                      <td key={k} className="px-3 py-2.5 text-right text-ink-2 tnum">
                        {s[k]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-5 py-3 text-xs text-ink-2">
          {fmtDayMonth(r.from)} – {fmtDayMonth(r.to)}. Students who joined later are counted from the day they joined.
        </p>
      </section>
    </div>
  );
}

function Stat({ label, value, status }: { label: string; value: number; status?: Status }) {
  const meta = status ? STATUS[status] : null;
  return (
    <div className="rounded-xl bg-page px-3 py-2.5">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
        {meta && <meta.icon className="size-3.5" style={{ color: meta.color }} aria-hidden />}
        {label}
      </dt>
      <dd className="mt-1 text-xl font-semibold text-ink">{value.toLocaleString('en-IN')}</dd>
    </div>
  );
}
