import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { AccessStatus, PhoneAccessPanel, usePhoneAccess } from '../components/phone';
import { useToast } from '../components/toast';
import { Button, CardHeader, ErrorNote, Field, Input, PageHeader, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import { fmtHHMM } from '../lib/format';
import type { Settings } from '../lib/types';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function SettingsPage() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/v1/admin/settings') });
  return (
    <div>
      <PageHeader title="Settings" subtitle="Class times decide who counts as present, late or absent." />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <div className="lg:col-span-3">{q.isPending ? <Spinner /> : q.isError ? <ErrorNote error={q.error} /> : <RulesForm initial={q.data} />}</div>
        <div className="lg:col-span-2">
          <PhoneCard />
        </div>
      </div>
    </div>
  );
}

function RulesForm({ initial }: { initial: Settings }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState(initial);
  const save = useMutation({
    mutationFn: () => api.send<Settings>('/v1/admin/settings', 'PUT', form),
    onSuccess: (r) => {
      setForm(r.data);
      queryClient.setQueryData(['settings'], r.data);
      for (const key of ['day', 'reports', 'student']) void queryClient.invalidateQueries({ queryKey: [key] });
      toast({ tone: 'success', title: 'Settings saved', description: 'Everyone’s status has been worked out again with the new times.' });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const toggleDay = (d: number) =>
    setForm((f) => ({ ...f, workingDays: f.workingDays.includes(d) ? f.workingDays.filter((x) => x !== d) : [...f.workingDays, d].sort() }));

  return (
    <form onSubmit={submit} className="card">
      <CardHeader title="Centre and class times" />
      <div className="space-y-5 p-5">
        <Field label="Centre name">
          <Input value={form.schoolName} onChange={(e) => setForm((f) => ({ ...f, schoolName: e.target.value }))} required minLength={2} maxLength={80} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="On time until" hint={`Arriving at or before ${fmtHHMM(form.onTimeUntil)} counts as present.`}>
            <Input type="time" value={form.onTimeUntil} onChange={(e) => setForm((f) => ({ ...f, onTimeUntil: e.target.value }))} required />
          </Field>
          <Field label="Absent if not in by" hint={`Later arrivals are late; no check-in by ${fmtHHMM(form.absentAfter)} is absent.`}>
            <Input type="time" value={form.absentAfter} onChange={(e) => setForm((f) => ({ ...f, absentAfter: e.target.value }))} required />
          </Field>
        </div>
        <TimelinePreview onTime={form.onTimeUntil} absent={form.absentAfter} />
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium text-ink">Class days</legend>
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d, i) => {
              const on = form.workingDays.includes(i);
              return (
                <button
                  type="button"
                  key={d}
                  onClick={() => toggleDay(i)}
                  aria-pressed={on}
                  className={cx('h-9 w-14 rounded-xl border text-sm font-medium', on ? 'border-ink bg-ink text-white' : 'border-black/10 bg-white text-ink-2 hover:text-ink')}
                >
                  {d}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-xs text-ink-2">On other days nobody is marked absent.</p>
        </fieldset>
        {save.isError && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-bad-text">{save.error instanceof Error ? save.error.message : 'Could not save'}</p>}
      </div>
      <div className="flex justify-end gap-2 border-t border-line bg-[#fbfbfc] px-5 py-4">
        <Button type="button" variant="ghost" onClick={() => setForm(initial)}>
          Reset
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

/** A small timeline so the two times are easy to picture. */
function TimelinePreview({ onTime, absent }: { onTime: string; absent: string }) {
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = toMin(onTime);
  const b = toMin(absent);
  if (!(b > a)) return <p className="text-sm text-bad-text">“Absent if not in by” must be later than “On time until”.</p>;
  const start = Math.max(0, a - 120);
  const end = Math.min(24 * 60, b + 60);
  const span = end - start;
  const seg = (from: number, to: number) => ({ flex: `${Math.max(0, to - from)} 1 0` });
  return (
    <div className="rounded-2xl bg-page p-4">
      <div className="flex h-7 gap-[2px] text-[12px] font-semibold">
        <div className="flex items-center rounded-[4px] bg-present px-2 text-white" style={seg(start, a)}>
          Present
        </div>
        <div className="flex items-center rounded-[4px] bg-late px-2 text-[#0b0b0b]" style={seg(a, b)}>
          Late
        </div>
        <div className="flex items-center rounded-[4px] bg-absent px-2 text-white" style={seg(b, end)}>
          Absent
        </div>
      </div>
      <div className="relative mt-1.5 h-4 text-[11px] text-ink-2 tnum">
        <span className="absolute -translate-x-1/2" style={{ left: `${((a - start) / span) * 100}%` }}>
          {fmtHHMM(onTime)}
        </span>
        <span className="absolute -translate-x-1/2" style={{ left: `${((b - start) / span) * 100}%` }}>
          {fmtHHMM(absent)}
        </span>
      </div>
    </div>
  );
}

function PhoneCard() {
  const q = usePhoneAccess();
  return (
    <section className="card" id="phone-access">
      <CardHeader title="Phone access" subtitle="What students type into the IMS Attendance app, and whether phones can reach this laptop" actions={q.data && <AccessStatus access={q.data} />} />
      <div className="space-y-5 p-5 text-sm">
        {q.isPending ? <Spinner /> : q.isError ? <ErrorNote error={q.error} /> : <PhoneAccessPanel access={q.data} onRecheck={() => void q.recheck()} checking={q.checking} />}
        <div className="border-t border-line pt-4">
          <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <KeyRound className="size-4" aria-hidden /> Student sign-in
          </p>
          <p className="text-ink-2">
            Student ID + 6-digit access code. Each student gets a code when you add them on the Students page. Lost it? Open the student and choose
            New access code.
          </p>
        </div>
      </div>
    </section>
  );
}
