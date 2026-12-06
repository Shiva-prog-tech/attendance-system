import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, CircleCheck, KeyRound, Lock, Smartphone, UserX, UserCheck, CircleX } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { TipRow } from '../components/charts';
import { MarkMenu } from '../components/marks';
import { useToast } from '../components/toast';
import { Avatar, Button, CardHeader, EmptyState, ErrorNote, Modal, Spinner, StatusPill, cx } from '../components/ui';
import { api } from '../lib/api';
import { addDays, dayOfMonth, fmtDate, fmtDateLong, fmtDayMonth, fmtTime, fmtTimeSec, mondayIndex, pct, relative } from '../lib/format';
import { STATUS } from '../lib/status';
import type { StudentProfile } from '../lib/types';
import { AccessCodeCard } from './Students';

const REASON: Record<string, string> = {
  ok: 'Accepted',
  invalid_code: 'Wrong code',
  locked: 'Locked out',
  unknown_room: 'Unknown beacon',
  room_inactive: 'Gate switched off',
};

export function StudentDetail() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['student', id.toUpperCase()], queryFn: () => api.get<StudentProfile>(`/v1/admin/students/${encodeURIComponent(id)}?days=35`) });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const { student, stats, history, checkins } = q.data;
  const today = history[history.length - 1];

  return (
    <div>
      <Link to="/students" className="mb-5 inline-flex items-center gap-1.5 text-sm font-medium text-ink-2 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden /> All students
      </Link>

      <section className="card p-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-4">
            <Avatar name={student.name} status={today?.status} size={64} />
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight text-ink">{student.name}</h1>
              <p className="mt-0.5 text-sm text-ink-2">
                <span className="tnum">{student.studentId}</span>
                {student.program && ` · ${student.program}`}
                {student.email && ` · ${student.email}`}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {today && <StatusPill status={today.status} label={`Today: ${STATUS[today.status].label}${today.firstSeenAt ? ` at ${fmtTime(today.firstSeenAt)}` : ''}`} />}
                {!student.active && <span className="rounded-full bg-black/[0.06] px-2.5 py-1 text-[13px] font-medium text-ink-2">Inactive</span>}
                {student.lockedUntil && new Date(student.lockedUntil) > new Date() && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-2.5 py-1 text-[13px] font-medium text-bad-text">
                    <Lock className="size-3.5" aria-hidden /> Locked until {fmtTime(student.lockedUntil)}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {today && today.status !== 'off' && <MarkMenu studentId={student.studentId} name={student.name} date={today.date} source={today.source} />}
            <ResetCode studentId={student.studentId} name={student.name} />
            <ToggleActive studentId={student.studentId} active={student.active} />
          </div>
        </div>
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <section className="card p-6">
          <p className="text-sm font-medium text-ink-2">
            {history[0] && student.enrolledOn > history[0].date ? `Attendance since joining on ${fmtDayMonth(student.enrolledOn)}` : 'Attendance, last 5 weeks'}
          </p>
          <p className="mt-2 text-[56px] leading-none font-semibold tracking-tight text-ink">{pct(stats.rate)}</p>
          <p className="mt-2 text-sm text-ink-2">
            Came in on {stats.present + stats.late} of {stats.total - stats.excused} class days{stats.excused > 0 ? ` (plus ${stats.excused} excused)` : ''}
          </p>
          <dl className="mt-6 grid grid-cols-2 gap-3">
            {(['present', 'late', 'absent', 'excused'] as const).map((s) => (
              <div key={s} className="rounded-xl bg-page px-3 py-2.5">
                <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
                  {(() => {
                    const Icon = STATUS[s].icon;
                    return <Icon className="size-3.5" style={{ color: STATUS[s].color }} aria-hidden />;
                  })()}
                  {STATUS[s].label}
                </dt>
                <dd className="mt-1 text-xl font-semibold text-ink">{stats[s]}</dd>
              </div>
            ))}
          </dl>
          {student.lastDevice && (
            <p className="mt-5 flex items-start gap-2 text-xs text-ink-2">
              <Smartphone className="mt-px size-3.5 shrink-0" aria-hidden />
              {[student.lastDevice.model, student.lastDevice.platform, student.lastDevice.osVersion && `OS ${student.lastDevice.osVersion}`, student.lastDevice.appVersion && `app ${student.lastDevice.appVersion}`]
                .filter(Boolean)
                .join(' · ')}
              {student.lastDevice.seenAt && ` · ${relative(student.lastDevice.seenAt)}`}
            </p>
          )}
        </section>

        <section className="card lg:col-span-2">
          <CardHeader title="Day by day" subtitle="Each square is one day. Hover or focus a day for the details." />
          <Calendar history={history.filter((h) => h.date >= student.enrolledOn)} />
        </section>
      </div>

      <section className="card mt-5">
        <CardHeader title="Check-in log" subtitle="Every time the phone reported a beacon, including refused ones" />
        {checkins.length === 0 ? (
          <EmptyState icon={CalendarDays} title="No check-ins yet">
            Once this student signs in on the phone app and walks past a gate, check-ins appear here.
          </EmptyState>
        ) : (
          <div className="relative mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-y border-line bg-[#fafafa] text-left text-xs text-ink-2">
                <tr>
                  <th className="px-5 py-2.5 font-medium">When</th>
                  <th className="px-5 py-2.5 font-medium">Gate</th>
                  <th className="px-5 py-2.5 font-medium">Result</th>
                  <th className="px-5 py-2.5 text-right font-medium">Signal</th>
                  <th className="px-5 py-2.5 font-medium">Device</th>
                </tr>
              </thead>
              <tbody className="tnum">
                {checkins.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-2.5 whitespace-nowrap text-ink">
                      {fmtDayMonth(new Date(c.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))} · {fmtTimeSec(c.at)}
                    </td>
                    <td className="px-5 py-2.5 text-ink-2">{c.gate}</td>
                    <td className="px-5 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-ink">
                        {c.accepted ? <CircleCheck className="size-4 text-present" aria-hidden /> : <CircleX className="size-4 text-absent" aria-hidden />}
                        {REASON[c.reason] ?? c.reason}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 text-right text-ink-2">{c.rssi != null ? `${c.rssi} dBm` : '–'}</td>
                    <td className="px-5 py-2.5 text-ink-2">
                      {c.simulated ? 'Demo simulator' : [c.deviceModel, c.platform].filter(Boolean).join(' · ') || '–'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// --- calendar of the last weeks -------------------------------------------------------------------------
function Calendar({ history }: { history: StudentProfile['history'] }) {
  const [tip, setTip] = useState<string | null>(null);
  if (history.length === 0) return null;
  const first = history[0]!.date;
  const lead = mondayIndex(first); // empty cells before the first day so columns are Mon..Sun
  const cells: (StudentProfile['history'][number] | null)[] = [...Array<null>(lead).fill(null), ...history];
  while (cells.length % 7) cells.push(null);
  const active = history.find((h) => h.date === tip);

  return (
    <div className="p-5">
      <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-medium text-ink-2">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-7 gap-1.5" role="grid" aria-label="Attendance calendar">
        {cells.map((c, i) => {
          if (!c) return <div key={`e${i}`} className="aspect-[1.6] rounded-lg" />;
          const meta = STATUS[c.status];
          const Icon = meta.icon;
          const isOff = c.status === 'off';
          return (
            <button
              key={c.date}
              role="gridcell"
              onPointerEnter={() => setTip(c.date)}
              onFocus={() => setTip(c.date)}
              onPointerLeave={() => setTip(null)}
              onBlur={() => setTip(null)}
              aria-label={`${fmtDateLong(c.date)}: ${meta.label}${c.firstSeenAt ? ` at ${fmtTime(c.firstSeenAt)}` : ''}`}
              className={cx(
                'relative flex aspect-[1.6] items-center justify-between rounded-lg px-2 text-left transition-transform hover:scale-[1.04]',
                tip === c.date && 'ring-2 ring-ink ring-offset-1',
              )}
              style={{ background: isOff ? '#f3f4f6' : meta.color, color: isOff ? '#8a8a8a' : meta.onColor }}
            >
              <span className="self-start pt-1.5 text-[11px] font-semibold tnum">{dayOfMonth(c.date)}</span>
              <Icon className="size-4 self-end mb-1.5" aria-hidden />
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex min-h-[44px] flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-2">
          {(['present', 'late', 'absent', 'excused', 'off'] as const).map((s) => (
            <li key={s} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px]" style={{ background: s === 'off' ? '#e5e7eb' : STATUS[s].color }} aria-hidden />
              {STATUS[s].label}
            </li>
          ))}
        </ul>
        <div className="text-[13px]" aria-live="polite">
          {active ? (
            <TipRow
              color={active.status === 'off' ? '#c2c2c2' : STATUS[active.status].color}
              value={STATUS[active.status].label}
              label={`${fmtDate(active.date)}${active.firstSeenAt ? ` · ${fmtTime(active.firstSeenAt)}` : ''}${active.gate ? ` · ${active.gate}` : ''}${active.manualNote ? ` · ${active.manualNote}` : ''}`}
            />
          ) : (
            <span className="text-ink-2">
              {fmtDayMonth(history[0]!.date)} – {fmtDayMonth(addDays(history[history.length - 1]!.date, 0))}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// --- actions ----------------------------------------------------------------------------------------------
function ResetCode({ studentId, name }: { studentId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const reset = useMutation({
    mutationFn: () => api.send<{ accessCode: string }>(`/v1/admin/students/${encodeURIComponent(studentId)}/reset-code`, 'POST'),
    onError: (err) => toast({ tone: 'error', title: 'Could not reset', description: err instanceof Error ? err.message : undefined }),
  });
  const close = () => {
    setOpen(false);
    reset.reset();
  };
  return (
    <>
      <Button icon={KeyRound} onClick={() => setOpen(true)}>
        New access code
      </Button>
      <Modal
        open={open}
        onClose={close}
        title={reset.data ? 'New access code' : `New access code for ${name}?`}
        subtitle={reset.data ? undefined : 'The old code stops working and the phone signed in with it is signed out. Any lock-out is cleared.'}
        footer={
          reset.data ? (
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button variant="primary" loading={reset.isPending} onClick={() => reset.mutate()}>
                Create new code
              </Button>
            </>
          )
        }
      >
        {reset.data ? <AccessCodeCard studentId={studentId} name={name} code={reset.data.data.accessCode} /> : <p className="text-sm text-ink-2">Give the new code to the student so they can sign in again.</p>}
      </Modal>
    </>
  );
}

function ToggleActive({ studentId, active }: { studentId: string; active: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const toggle = useMutation({
    mutationFn: () => api.send(`/v1/admin/students/${encodeURIComponent(studentId)}`, 'PATCH', { active: !active }),
    onSuccess: () => {
      for (const key of ['student', 'day', 'reports']) void queryClient.invalidateQueries({ queryKey: [key] });
      toast({ tone: 'success', title: active ? 'Student deactivated' : 'Student active again', description: active ? 'They no longer count in attendance and cannot check in.' : undefined });
    },
  });
  return (
    <Button variant={active ? 'danger' : 'secondary'} icon={active ? UserX : UserCheck} loading={toggle.isPending} onClick={() => toggle.mutate()}>
      {active ? 'Deactivate' : 'Activate'}
    </Button>
  );
}
