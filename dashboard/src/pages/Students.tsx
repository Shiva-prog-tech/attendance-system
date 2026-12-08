import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownUp, Download, KeyRound, Search, UserPlus, Users } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { MarkMenu } from '../components/marks';
import { useToast } from '../components/toast';
import { Avatar, Button, CopyButton, DateStepper, EmptyState, ErrorNote, Field, Input, Modal, PageHeader, Spinner, StatusPill, cx } from '../components/ui';
import { api } from '../lib/api';
import { fmtDate, fmtTime, todayKey } from '../lib/format';
import { STATUS } from '../lib/status';
import type { DayView, Status } from '../lib/types';

type Sort = 'name' | 'arrival' | 'status';
const STATUS_RANK: Record<Status, number> = { pending: 0, absent: 1, partial: 2, late: 3, present: 4, excused: 5, off: 6 };

export function Students() {
  const [date, setDate] = useState(todayKey());
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | Status>('all');
  const [sort, setSort] = useState<Sort>('name');
  const [params, setParams] = useSearchParams();
  const [adding, setAddingState] = useState(params.get('add') === '1');
  const setAdding = (open: boolean) => {
    setAddingState(open);
    if (!open && params.has('add')) setParams({}, { replace: true });
  };
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['day', date], queryFn: () => api.get<DayView>(`/v1/admin/day?date=${date}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });

  const counts = useMemo(() => {
    const c: Partial<Record<Status, number>> = {};
    for (const r of q.data?.rows ?? []) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [q.data]);

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorNote error={q.error} />;
  const day = q.data;

  const rows = day.rows
    .filter((r) => filter === 'all' || r.status === filter)
    .filter((r) => !query || `${r.name} ${r.studentId} ${r.program}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => {
      if (sort === 'arrival') return (a.firstSeenAt ?? '9') < (b.firstSeenAt ?? '9') ? -1 : (a.firstSeenAt ?? '9') > (b.firstSeenAt ?? '9') ? 1 : a.name.localeCompare(b.name);
      if (sort === 'status') return STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
  const chips: ('all' | Status)[] = ['all', ...(['present', 'late', 'partial', 'pending', 'absent', 'excused', 'off'] as Status[]).filter((s) => counts[s])];
  const exportHref = `/api/v1/admin/reports/export.csv?from=${date}&to=${date}`;

  return (
    <div className={cx('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
      <PageHeader
        title="Students"
        subtitle={`${day.rows.length} enrolled · register for ${fmtDate(day.date)}`}
        actions={
          <>
            <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-xl border border-black/10 bg-white px-4 text-sm font-medium text-ink hover:bg-black/[0.03]">
              <Download className="size-4" aria-hidden /> Export day
            </a>
            <Button variant="primary" icon={UserPlus} onClick={() => setAdding(true)}>
              Add student
            </Button>
          </>
        }
      />

      {/* Filters: one row above the content they scope */}
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <DateStepper date={date} max={day.today} onChange={setDate} />
        <label className="relative block lg:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, ID or batch"
            aria-label="Search students"
            className="h-10 w-full rounded-xl border border-black/10 bg-white pr-3 pl-9 text-sm outline-none focus:border-ink/40 focus:ring-4 focus:ring-black/[0.06]"
          />
        </label>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
          {chips.map((f) => {
            const selected = filter === f;
            return (
              <button
                key={f}
                onClick={() => setFilter(f)}
                aria-pressed={selected}
                className={cx(
                  'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium',
                  selected ? 'border-ink bg-ink text-white' : 'border-black/10 bg-white text-ink hover:bg-black/[0.03]',
                )}
              >
                {f !== 'all' && <span className="size-2 rounded-full" style={{ background: STATUS[f].color }} aria-hidden />}
                {f === 'all' ? 'All' : STATUS[f].label}
                <span className={cx('tnum', selected ? 'text-white/70' : 'text-ink-2')}>{f === 'all' ? day.rows.length : counts[f]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={Users} title="No students match">
            Change the search or the status filter.
          </EmptyState>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm md:min-w-[760px]">
              <thead className="border-b border-line bg-[#fafafa] text-left text-xs text-ink-2">
                <tr>
                  <SortTh label="Student" active={sort === 'name'} onClick={() => setSort('name')} />
                  <th className="hidden px-4 py-3 font-medium md:table-cell">Batch</th>
                  <SortTh label="Status" active={sort === 'status'} onClick={() => setSort('status')} />
                  <SortTh label="Arrived" active={sort === 'arrival'} onClick={() => setSort('arrival')} className="hidden sm:table-cell" />
                  <th className="hidden px-4 py-3 font-medium md:table-cell">Gate</th>
                  <th className="hidden px-4 py-3 text-right font-medium md:table-cell">Check-ins</th>
                  <th className="w-12 px-4 py-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.studentId} className="cursor-pointer border-b border-line last:border-0 hover:bg-black/[0.015]" onClick={() => navigate(`/students/${r.studentId}`)}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <Avatar name={r.name} size={34} />
                        <div className="min-w-0">
                          <Link to={`/students/${r.studentId}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-ink hover:underline">
                            {r.name}
                          </Link>
                          <p className="text-xs text-ink-2 tnum">{r.studentId}</p>
                          {r.program && <p className="truncate text-xs text-ink-2 md:hidden">{r.program}</p>}
                        </div>
                      </div>
                    </td>
                    <td className="hidden px-4 py-3 text-ink-2 md:table-cell">{r.program || '–'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <StatusPill status={r.status} size="sm" />
                        {r.firstSeenAt && <span className="text-[11px] text-ink-2 tnum sm:hidden">in at {fmtTime(r.firstSeenAt)}</span>}
                        {r.source === 'manual' && <span className="text-[11px] text-ink-2">by staff{r.manualNote ? ` · ${r.manualNote}` : ''}</span>}
                      </div>
                    </td>
                    <td className="hidden px-4 py-3 text-ink tnum sm:table-cell">{r.firstSeenAt ? fmtTime(r.firstSeenAt) : <span className="text-ink-2">–</span>}</td>
                    <td className="hidden px-4 py-3 text-ink-2 md:table-cell">{r.gate?.name ?? '–'}</td>
                    <td className="hidden px-4 py-3 text-right text-ink-2 tnum md:table-cell">{r.checkinCount}</td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      {r.status !== 'off' && <MarkMenu studentId={r.studentId} name={r.name} date={day.date} source={r.source} compact />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <AddStudent open={adding} onClose={() => setAdding(false)} programs={[...new Set(day.rows.map((r) => r.program).filter(Boolean))]} />
    </div>
  );
}

function SortTh({ label, active, onClick, className }: { label: string; active: boolean; onClick: () => void; className?: string }) {
  return (
    <th className={cx('px-4 py-3 font-medium', className)} aria-sort={active ? 'ascending' : 'none'}>
      <button onClick={onClick} className={cx('inline-flex items-center gap-1 hover:text-ink', active && 'text-ink')}>
        {label}
        <ArrowDownUp className={cx('size-3', active ? 'opacity-100' : 'opacity-40')} aria-hidden />
      </button>
    </th>
  );
}

// --- add a student (access code shown once) ------------------------------------------------------------
export function AccessCodeCard({ studentId, name, code }: { studentId: string; name: string; code: string }) {
  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-page p-5 text-center">
        <p className="text-xs font-medium text-ink-2">Access code for {name}</p>
        <p className="mt-2 text-4xl font-semibold tracking-[0.25em] text-ink tnum">{code}</p>
        <p className="mt-2 text-sm text-ink-2">
          Student ID <strong className="font-semibold text-ink">{studentId}</strong>
        </p>
      </div>
      <div className="flex items-start gap-2.5 rounded-xl border border-line p-3 text-[13px] text-ink-2">
        <KeyRound className="mt-0.5 size-4 shrink-0 text-ink" aria-hidden />
        <p>
          The student signs in to the phone app with these. <strong className="font-medium text-ink">This code is shown only once</strong>; you can make a new one from the
          student’s page later.
        </p>
      </div>
      <div className="flex justify-center">
        <CopyButton text={`Student ID: ${studentId}\nAccess code: ${code}`} label="Copy both" />
      </div>
    </div>
  );
}

function AddStudent({ open, onClose, programs }: { open: boolean; onClose: () => void; programs: string[] }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ studentId: '', name: '', program: '', email: '' });
  const [created, setCreated] = useState<{ studentId: string; name: string; accessCode: string } | null>(null);
  const add = useMutation({
    mutationFn: () => api.send<{ studentId: string; name: string; accessCode: string }>('/v1/admin/students', 'POST', form),
    onSuccess: (r) => {
      setCreated(r.data);
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      toast({ tone: 'success', title: `${r.data.name} added` });
    },
  });
  const close = () => {
    onClose();
    setCreated(null);
    add.reset();
    setForm({ studentId: '', name: '', program: '', email: '' });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Modal
      open={open}
      onClose={close}
      title={created ? 'Student added' : 'Add a student'}
      subtitle={created ? undefined : 'They can check in from today. You will get their phone-app access code next.'}
      footer={
        created ? (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="add-student" loading={add.isPending}>
              Add student
            </Button>
          </>
        )
      }
    >
      {created ? (
        <AccessCodeCard studentId={created.studentId} name={created.name} code={created.accessCode} />
      ) : (
        <form id="add-student" onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Student ID" hint="Letters, digits and dashes">
              <Input value={form.studentId} onChange={set('studentId')} placeholder="IMS2026049" required maxLength={20} pattern="[A-Za-z0-9\-]+" />
            </Field>
            <Field label="Full name">
              <Input value={form.name} onChange={set('name')} placeholder="Asha Kumar" required minLength={2} maxLength={80} />
            </Field>
          </div>
          <Field label="Batch / programme">
            <Input value={form.program} onChange={set('program')} list="programs" placeholder="CAT 2026 · Morning batch" maxLength={80} />
            <datalist id="programs">
              {programs.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Field>
          <Field label="Email (optional)">
            <Input type="email" value={form.email} onChange={set('email')} placeholder="asha@example.com" />
          </Field>
          {add.isError && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-bad-text">{add.error instanceof Error ? add.error.message : 'Could not add'}</p>}
        </form>
      )}
    </Modal>
  );
}
