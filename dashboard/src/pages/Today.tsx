import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Clock, DoorOpen, Footprints, Play, School, Search, ShieldAlert, Sparkles, Users } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';

import { ArrivalsChart, Legend, SegmentedBar, statusParts } from '../components/charts';
import { GetStarted, useSetup } from '../components/GetStarted';
import { MarkMenu } from '../components/marks';
import { useToast } from '../components/toast';
import { Avatar, Button, CardHeader, DateStepper, EmptyState, ErrorNote, Menu, MenuItem, PageHeader, Segmented, Spinner, StatusIcon, StatusPill, cx } from '../components/ui';
import { api } from '../lib/api';
import { fmtDate, fmtDateLong, fmtHHMM, fmtTime, greeting, pct, plural, relative, todayKey } from '../lib/format';
import { useNow } from '../lib/hooks';
import { useLive } from '../lib/live';
import { DAY_ORDER, STATUS, isIn } from '../lib/status';
import type { DayRow, DayView, GateToday, Me, Status } from '../lib/types';

type Filter = 'all' | Status;

export function Today({ me }: { me: Me }) {
  const [date, setDate] = useState(todayKey());
  const [filter, setFilter] = useState<Filter>('all');
  const rosterRef = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ['day', date],
    queryFn: () => api.get<DayView>(`/v1/admin/day?date=${date}`),
    refetchInterval: 60_000, // "not arrived yet" turns into "absent" at the cut-off without any check-in
    placeholderData: keepPreviousData,
  });
  const setup = useSetup();

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const day = q.data;
  const max = day.today;

  const pickFilter = (f: Filter) => {
    setFilter(f);
    rosterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className={cx('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <PageHeader
        eyebrow={day.isToday ? `${greeting()} · ${fmtDateLong(day.date)}` : fmtDateLong(day.date)}
        title={day.isToday ? 'Who’s here today' : `Attendance on ${fmtDate(day.date)}`}
        actions={
          <>
            <DateStepper date={date} max={max} onChange={setDate} />
            {!day.isToday && (
              <Button variant="ghost" onClick={() => setDate(max)}>
                Back to today
              </Button>
            )}
            {me.demoMode && day.isToday && <SimulateMenu rows={day.rows} gates={day.gates} />}
          </>
        }
      />

      {setup.data && !setup.data.firstCheckin && <GetStarted setup={setup.data} />}

      {day.totals.total === 0 ? (
        setup.data?.firstCheckin ? (
          <div className="card">
            <EmptyState icon={Users} title="No students yet">
              Add students on the Students page.
            </EmptyState>
          </div>
        ) : null
      ) : (
        <>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <HeroCard day={day} onShowMissing={() => pickFilter(day.totals.pending > 0 ? 'pending' : 'absent')} />
            <ArrivalsFeed day={day} />
          </div>

          <StatusTiles day={day} active={filter} onPick={pickFilter} />

          <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-3">
            <ArrivalsCard day={day} />
            <GatesCard gates={day.gates} isToday={day.isToday} />
          </div>

          <div ref={rosterRef} className="scroll-mt-24">
            <Roster day={day} filter={filter} setFilter={setFilter} />
          </div>
        </>
      )}
    </div>
  );
}

// --- the headline ----------------------------------------------------------------------------------
function HeroCard({ day, onShowMissing }: { day: DayView; onShowMissing: () => void }) {
  const t = day.totals;
  const inNow = t.present + t.late;
  const expected = t.total;
  const parts = statusParts(t, DAY_ORDER);
  const notIn = t.pending + t.absent;
  return (
    <section className="card relative flex flex-col overflow-hidden p-6 lg:col-span-2 lg:p-7" aria-labelledby="hero-title">
      <div className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-[radial-gradient(circle,rgba(10,172,35,0.10),transparent_70%)]" />
      <div className="relative flex flex-wrap items-start justify-between gap-6">
        <div>
          <p id="hero-title" className="text-sm font-medium text-ink-2">
            {day.isToday ? 'In the building today' : 'Came in that day'}
          </p>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-[64px] leading-none font-semibold tracking-tight text-ink">{inNow}</span>
            <span className="text-xl font-medium text-ink-2">of {plural(expected, 'student')}</span>
          </p>
          <p className="mt-3 text-[15px] text-ink">
            {expected === 0 ? (
              'No class today.'
            ) : notIn === 0 ? (
              <>Everyone expected is accounted for.</>
            ) : day.isToday && t.pending > 0 ? (
              <>
                <strong className="font-semibold">{t.pending}</strong> not here yet
                {t.absent > 0 && (
                  <>
                    {' '}
                    · <strong className="font-semibold">{t.absent}</strong> absent
                  </>
                )}
              </>
            ) : (
              <>
                <strong className="font-semibold">{t.absent}</strong> absent
              </>
            )}
          </p>
        </div>
        <div className="rounded-2xl bg-page px-4 py-3 sm:text-right">
          <p className="text-xs font-medium text-ink-2">Attendance rate</p>
          <p className="mt-0.5 text-2xl font-semibold text-ink">{pct(t.rate)}</p>
          <p className="text-xs text-ink-2">present + late</p>
        </div>
      </div>

      <div className="relative mt-7">
        <SegmentedBar parts={parts} ariaLabel={`Split of ${expected} students`} />
        <div className="mt-3">
          <Legend items={parts.filter((p) => p.value > 0).map((p) => ({ label: p.label, color: p.color }))} />
        </div>
      </div>

      <MissingList rows={day.rows} isToday={day.isToday} onShowAll={onShowMissing} />

      <div className="relative mt-auto flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-4 text-[13px] text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <Clock className="size-4" aria-hidden /> On time until <strong className="font-medium text-ink">{fmtHHMM(day.settings.onTimeUntil)}</strong>
        </span>
        <span>
          Absent if not in by <strong className="font-medium text-ink">{fmtHHMM(day.settings.absentAfter)}</strong>
        </span>
        {day.rejectedCheckins > 0 && (
          <span className="inline-flex items-center gap-1.5" title="Wrong or replayed beacon codes. Nobody is marked present by these.">
            <ShieldAlert className="size-4" aria-hidden /> {plural(day.rejectedCheckins, 'check-in')} refused
          </span>
        )}
      </div>
    </section>
  );
}

/** The names behind the gap: who is not in yet (today) or was absent, so nobody has to scroll to find them. */
function MissingList({ rows, isToday, onShowAll }: { rows: DayRow[]; isToday: boolean; onShowAll: () => void }) {
  const missing = rows
    .filter((r) => r.status === 'pending' || r.status === 'absent')
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'pending' ? -1 : 1));
  if (missing.length === 0) return <div className="mb-6" />;
  const shown = missing.slice(0, 8);
  const pending = missing.some((r) => r.status === 'pending');
  return (
    <div className="relative mt-6 mb-6">
      <p className="mb-2.5 text-[13px] font-medium text-ink">
        {isToday && pending ? 'Still to arrive' : 'Absent'} <span className="font-normal text-ink-2">· {missing.length}</span>
      </p>
      <ul className="flex flex-wrap gap-2">
        {shown.map((r) => (
          <li key={r.studentId}>
            <Link
              to={`/students/${r.studentId}`}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-white py-1 pr-3 pl-1 text-[13px] font-medium text-ink hover:border-black/20"
              title={`${r.name} · ${STATUS[r.status].label}`}
            >
              <Avatar name={r.name} size={24} />
              {r.name}
              <StatusIcon status={r.status} className="size-3.5" />
            </Link>
          </li>
        ))}
        {missing.length > shown.length && (
          <li>
            <button onClick={onShowAll} className="inline-flex h-[34px] items-center rounded-full bg-black/[0.05] px-3 text-[13px] font-medium text-ink hover:bg-black/[0.08]">
              +{missing.length - shown.length} more
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

// --- live arrivals ---------------------------------------------------------------------------------
function ArrivalsFeed({ day }: { day: DayView }) {
  const { recent } = useLive();
  const now = useNow(15_000);
  const list = day.recentArrivals;
  return (
    <section className="card flex max-h-[430px] flex-col" aria-labelledby="feed-title">
      <CardHeader
        title={<span id="feed-title">{day.isToday ? 'Arriving now' : 'Last arrivals'}</span>}
        subtitle={day.isToday ? 'Newest first, straight from the gates' : fmtDate(day.date)}
      />
      {list.length === 0 ? (
        <EmptyState icon={Footprints} title="No check-ins yet">
          When a student walks past a gate beacon, their name appears here within a second.
        </EmptyState>
      ) : (
        <ul className="mt-3 flex-1 overflow-y-auto px-2 pb-3">
          {list.map((r) => {
            const fresh = !!recent[r.studentId] && now - recent[r.studentId]! < 12_000;
            return (
              <li key={r.studentId} className={cx('rounded-xl', fresh && 'animate-flash')}>
                <Link to={`/students/${r.studentId}`} className={cx('flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-black/[0.03]', fresh && 'animate-pop')}>
                  <Avatar name={r.name} size={36} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">{r.name}</p>
                    <p className="truncate text-xs text-ink-2">
                      {r.gate?.name ?? 'Staff mark'}
                      {r.firstSeenAt && ` · ${day.isToday && now - Date.parse(r.firstSeenAt) < 3_600_000 ? relative(r.firstSeenAt, now) : fmtTime(r.firstSeenAt)}`}
                    </p>
                  </div>
                  <StatusPill status={r.status} size="sm" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// --- one tile per status (they filter the list below) ----------------------------------------------------
function StatusTiles({ day, active, onPick }: { day: DayView; active: Filter; onPick: (f: Filter) => void }) {
  const t = day.totals;
  const hints: Record<string, string> = {
    present: `in by ${fmtHHMM(day.settings.onTimeUntil)}`,
    late: `after ${fmtHHMM(day.settings.onTimeUntil)}`,
    pending: `absent at ${fmtHHMM(day.settings.absentAfter)}`,
    absent: day.isToday ? `not in by ${fmtHHMM(day.settings.absentAfter)}` : 'did not come in',
    excused: 'leave approved',
  };
  const order: Status[] = day.isToday && t.pending > 0 ? ['present', 'late', 'pending', 'absent', 'excused'] : ['present', 'late', 'absent', 'excused'];
  return (
    <div className={cx('mt-5 grid grid-cols-2 gap-3 sm:gap-4', order.length === 5 ? 'sm:grid-cols-3 lg:grid-cols-5' : 'sm:grid-cols-4')}>
      {order.map((s) => {
        const meta = STATUS[s];
        const selected = active === s;
        return (
          <button
            key={s}
            onClick={() => onPick(selected ? 'all' : s)}
            aria-pressed={selected}
            className={cx(
              'card group flex flex-col items-start p-4 text-left transition-all hover:-translate-y-0.5 hover:shadow-md',
              selected && 'ring-2 ring-ink ring-offset-2 ring-offset-page',
            )}
          >
            <span className="flex w-full items-center justify-between">
              <span className="inline-flex size-9 items-center justify-center rounded-xl" style={{ background: meta.tint }}>
                <meta.icon className="size-5" style={{ color: meta.color }} aria-hidden />
              </span>
              <ArrowUpRight className="size-4 text-ink-2 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
            </span>
            <span className="mt-3 text-[30px] leading-none font-semibold text-ink">{t[s as keyof typeof t] as number}</span>
            <span className="mt-1.5 text-sm font-medium text-ink">{meta.label}</span>
            <span className="text-xs text-ink-2">{hints[s]}</span>
          </button>
        );
      })}
    </div>
  );
}

// --- arrivals over the morning ---------------------------------------------------------------------------
function ArrivalsCard({ day }: { day: DayView }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const arrived = day.bins.reduce((s, b) => s + b.count, 0);
  const peak = day.bins.filter((b) => !b.later).reduce<(typeof day.bins)[number] | null>((best, b) => (!best || b.count > best.count ? b : best), null);
  return (
    <section className="card lg:col-span-2" aria-labelledby="arrivals-title">
      <CardHeader
        title={<span id="arrivals-title">When students arrived</span>}
        subtitle={
          arrived > 0 && peak
            ? `Busiest ${day.binSize} minutes: ${fmtHHMM(peak.start)} – ${fmtHHMM(peak.end)} (${peak.count} students)`
            : `First check-in of each student, per ${day.binSize} minutes`
        }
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
            <Legend
              items={[
                { label: 'On time', color: STATUS.present.color },
                { label: 'Late', color: STATUS.late.color },
              ]}
            />
            <div className="mt-2">
              <ArrivalsChart bins={day.bins} binSize={day.binSize} onTimeUntil={day.settings.onTimeUntil} />
            </div>
          </>
        ) : (
          <div className="max-h-[280px] overflow-y-auto rounded-xl border border-line">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-[#fafafa] text-left text-xs text-ink-2">
                <tr>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 text-right font-medium">Arrived</th>
                  <th className="px-3 py-2 font-medium">On time?</th>
                </tr>
              </thead>
              <tbody className="tnum">
                {day.bins.map((b) => (
                  <tr key={b.start} className="border-t border-line">
                    <td className="px-3 py-1.5">{b.later ? `After ${fmtHHMM(b.start)}` : `${fmtHHMM(b.start)} – ${fmtHHMM(b.end)}`}</td>
                    <td className="px-3 py-1.5 text-right">{b.count}</td>
                    <td className="px-3 py-1.5">{b.late ? 'Late' : 'On time'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

// --- gates -----------------------------------------------------------------------------------------
function GatesCard({ gates, isToday }: { gates: GateToday[]; isToday: boolean }) {
  const { gatePulse } = useLive();
  const now = useNow(5_000);
  return (
    <section className="card" aria-labelledby="gates-title">
      <CardHeader
        title={<span id="gates-title">Gates</span>}
        subtitle={isToday ? 'Check-ins at each beacon today' : 'Check-ins that day'}
        actions={
          <Link to="/gates" className="text-[13px] font-medium text-ink-2 hover:text-ink">
            Manage
          </Link>
        }
      />
      <ul className="space-y-2 p-4">
        {gates.map((g) => {
          const pulsing = !!gatePulse[g.roomId] && now - gatePulse[g.roomId]! < 4_000;
          const Icon = g.kind === 'gate' ? DoorOpen : School;
          return (
            <li key={g.roomId} className="flex items-center gap-3 rounded-xl border border-line px-3 py-3">
              <span className="relative inline-flex size-10 items-center justify-center rounded-xl bg-page">
                {pulsing && <span className="absolute inset-0 animate-ping-slow rounded-xl bg-present/40" />}
                <Icon className="relative size-5 text-ink" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink">{g.name}</p>
                <p className="truncate text-xs text-ink-2">
                  {g.active ? (g.lastCheckinAt ? `Last check-in ${relative(g.lastCheckinAt, now)}` : 'No check-ins yet') : 'Switched off'}
                </p>
              </div>
              <div className="text-right">
                <p className="text-lg leading-none font-semibold text-ink">{g.checkinsToday}</p>
                <p className="mt-1 text-[11px] text-ink-2">check-ins</p>
              </div>
            </li>
          );
        })}
        {gates.length === 0 && <p className="px-1 py-6 text-center text-sm text-ink-2">No gates yet. Add one on the Gates page.</p>}
      </ul>
    </section>
  );
}

// --- everyone ----------------------------------------------------------------------------------------
const ROSTER_ORDER: Record<Status, number> = { pending: 0, absent: 1, late: 2, present: 3, excused: 4, off: 5 };

function Roster({ day, filter, setFilter }: { day: DayView; filter: Filter; setFilter: (f: Filter) => void }) {
  const [query, setQuery] = useState('');
  const { recent } = useLive();
  const now = useNow(15_000);
  const counts = useMemo(() => {
    const c: Partial<Record<Status, number>> = {};
    for (const r of day.rows) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [day.rows]);
  const rows = day.rows
    .filter((r) => r.status !== 'off')
    .filter((r) => filter === 'all' || r.status === filter)
    .filter((r) => !query || `${r.name} ${r.studentId} ${r.program}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => ROSTER_ORDER[a.status] - ROSTER_ORDER[b.status] || a.name.localeCompare(b.name));
  const chips: Filter[] = ['all', ...(['pending', 'absent', 'late', 'present', 'excused'] as Status[]).filter((s) => counts[s])];

  return (
    <section className="card mt-5" aria-labelledby="roster-title">
      <div className="flex flex-col gap-4 px-5 pt-5 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 id="roster-title" className="text-[15px] font-semibold text-ink">
            Everyone
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-2">Who still needs to arrive comes first. Use “⋯” to mark someone by hand.</p>
        </div>
        <label className="relative block md:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name or ID"
            className="h-9 w-full rounded-xl border border-black/10 bg-white pr-3 pl-9 text-sm outline-none focus:border-ink/40 focus:ring-4 focus:ring-black/[0.06]"
            aria-label="Search students"
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-2 px-5 pt-4" role="group" aria-label="Filter by status">
        {chips.map((f) => {
          const selected = filter === f;
          const n = f === 'all' ? day.rows.filter((r) => r.status !== 'off').length : counts[f] ?? 0;
          return (
            <button
              key={f}
              onClick={() => setFilter(f)}
              aria-pressed={selected}
              className={cx(
                'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors',
                selected ? 'border-ink bg-ink text-white' : 'border-black/10 bg-white text-ink hover:bg-black/[0.03]',
              )}
            >
              {f === 'all' ? <Users className="size-3.5" aria-hidden /> : <span className="size-2 rounded-full" style={{ background: STATUS[f].color }} aria-hidden />}
              {f === 'all' ? 'All' : STATUS[f].label}
              <span className={cx('tnum', selected ? 'text-white/70' : 'text-ink-2')}>{n}</span>
            </button>
          );
        })}
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={Sparkles} title={filter === 'all' ? 'No students match' : `Nobody is ${STATUS[filter].label.toLowerCase()}`}>
          {query ? 'Try another name or ID.' : null}
        </EmptyState>
      ) : (
        <ul className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {rows.map((r) => (
            <StudentTile key={r.studentId} row={r} date={day.date} fresh={!!recent[r.studentId] && now - recent[r.studentId]! < 12_000} />
          ))}
        </ul>
      )}
    </section>
  );
}

function StudentTile({ row, date, fresh }: { row: DayRow; date: string; fresh: boolean }) {
  const detail = isIn(row.status)
    ? `${row.firstSeenAt ? fmtTime(row.firstSeenAt) : 'Marked by staff'}${row.gate ? ` · ${row.gate.name}` : ''}`
    : row.status === 'excused'
      ? row.manualNote || 'Leave approved'
      : row.status === 'pending'
        ? 'Not here yet'
        : row.firstSeenAt
          ? `Seen ${fmtTime(row.firstSeenAt)} · marked absent by staff`
          : 'No check-in';
  return (
    <li className={cx('flex items-center gap-3 rounded-2xl border border-line bg-white p-3 transition-shadow hover:shadow-sm', fresh && 'animate-flash')}>
      <Avatar name={row.name} status={row.status} size={42} />
      <Link to={`/students/${row.studentId}`} className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink hover:underline">{row.name}</p>
        <p className="truncate text-xs text-ink-2">
          <span className="font-medium text-ink">{STATUS[row.status].label}</span> · {detail}
        </p>
        {row.source === 'manual' && <p className="truncate text-[11px] text-ink-2">Set by staff</p>}
      </Link>
      <MarkMenu studentId={row.studentId} name={row.name} date={date} source={row.source} compact />
    </li>
  );
}

// --- demo: make students walk in ---------------------------------------------------------------------
function SimulateMenu({ rows, gates }: { rows: DayRow[]; gates: GateToday[] }) {
  const toast = useToast();
  const waiting = rows.filter((r) => r.status === 'pending' || r.status === 'absent').length;
  const arrivals = useMutation({
    mutationFn: (count: number) => api.send<{ scheduled: number }>('/v1/admin/simulate/arrivals', 'POST', { count }),
    onSuccess: (r) => toast({ tone: 'info', icon: Footprints, title: r.message, description: r.data.scheduled ? 'Watch them appear one by one.' : undefined }),
    onError: (err) => toast({ tone: 'error', title: 'Simulation failed', description: err instanceof Error ? err.message : undefined }),
  });
  const wrong = useMutation({
    mutationFn: () => {
      const target = rows.find((r) => r.status === 'pending') ?? rows[0];
      const gate = gates.find((g) => g.active);
      if (!target || !gate) throw new Error('Need a student and an active gate');
      return api.send('/v1/admin/simulate/checkin', 'POST', { studentId: target.studentId, roomId: gate.roomId, wrongCode: true });
    },
    onError: (err) => toast({ tone: 'error', title: 'Simulation failed', description: err instanceof Error ? err.message : undefined }),
  });
  return (
    <Menu
      trigger={(open, toggle) => (
        <Button variant="primary" icon={Play} onClick={toggle} aria-expanded={open} loading={arrivals.isPending}>
          Simulate arrivals
        </Button>
      )}
    >
      {(close) => (
        <>
          <p className="max-w-[260px] px-2.5 pt-1 pb-2 text-xs text-ink-2">
            Demo: real beacon codes from each gate’s key go through the same check as a phone. {plural(waiting, 'student')} still to arrive.
          </p>
          {[3, 10, 50].map((n) => (
            <MenuItem key={n} icon={<Footprints className="size-4 text-ink-2" />} onClick={() => (close(), arrivals.mutate(n))}>
              {n === 50 ? 'Everyone else walks in' : `${n} students walk in`}
            </MenuItem>
          ))}
          <div className="my-1 h-px bg-line" />
          <MenuItem icon={<ShieldAlert className="size-4 text-ink-2" />} onClick={() => (close(), wrong.mutate())}>
            Try a fake (wrong) code
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
