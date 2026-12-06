import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bluetooth, DoorOpen, KeyRound, MapPin, Plus, Power, Radio, School, TriangleExclamationPoint } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { useToast } from '../components/toast';
import { Button, CopyButton, EmptyState, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, cx } from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { useNow } from '../lib/hooks';
import { useLive } from '../lib/live';
import type { Gate, Me, NewKey } from '../lib/types';

export function Gates({ me }: { me: Me }) {
  const q = useQuery({ queryKey: ['gates'], queryFn: () => api.get<Gate[]>('/v1/admin/gates'), refetchInterval: 30_000 });
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState<(NewKey & { name: string }) | null>(null);

  return (
    <div>
      <PageHeader
        title="Gates & beacons"
        subtitle="Each gate has an ESP32 beacon that broadcasts a code which changes every 30 seconds. Phones near it check the student in."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>
            Add gate
          </Button>
        }
      />
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorNote error={q.error} />
      ) : q.data.length === 0 ? (
        <div className="card">
          <EmptyState icon={Radio} title="No gates yet">
            Add the first gate, then set up its ESP32 with the command you get.
          </EmptyState>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((g) => (
            <GateCard key={g.roomId} gate={g} onKey={(k) => setKey({ ...k, name: g.name })} demo={me.demoMode} />
          ))}
        </div>
      )}

      <HowItWorks />
      <AddGate open={adding} onClose={() => setAdding(false)} onCreated={(k, name) => (setAdding(false), setKey({ ...k, name }))} />
      <KeyModal data={key} onClose={() => setKey(null)} />
    </div>
  );
}

function GateCard({ gate, onKey, demo }: { gate: Gate; onKey: (k: NewKey) => void; demo: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { gatePulse } = useLive();
  const now = useNow(5_000);
  const [confirmKey, setConfirmKey] = useState(false);
  const pulsing = !!gatePulse[gate.roomId] && now - gatePulse[gate.roomId]! < 4_000;
  const Icon = gate.kind === 'gate' ? DoorOpen : School;

  const toggle = useMutation({
    mutationFn: () => api.send(`/v1/admin/gates/${gate.roomId}`, 'PATCH', { active: !gate.active }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      toast({ tone: 'success', title: gate.active ? `${gate.name} switched off` : `${gate.name} switched on`, description: gate.active ? 'Check-ins from this beacon are refused.' : undefined });
    },
  });
  const newKey = useMutation({
    mutationFn: () => api.send<NewKey>(`/v1/admin/gates/${gate.roomId}/new-key`, 'POST'),
    onSuccess: (r) => {
      setConfirmKey(false);
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      onKey(r.data);
    },
    onError: (err) => toast({ tone: 'error', title: 'Could not create a key', description: err instanceof Error ? err.message : undefined }),
  });
  const test = useMutation({
    mutationFn: async () => {
      const day = await api.get<{ rows: { studentId: string; status: string }[] }>('/v1/admin/day');
      const who = day.rows.find((r) => r.status === 'pending') ?? day.rows[0];
      if (!who) throw new Error('No students');
      return api.send('/v1/admin/simulate/checkin', 'POST', { studentId: who.studentId, roomId: gate.roomId });
    },
    onError: (err) => toast({ tone: 'error', title: 'Test failed', description: err instanceof Error ? err.message : undefined }),
  });

  return (
    <section className={cx('card flex flex-col p-5', !gate.active && 'opacity-75')}>
      <div className="flex items-start gap-4">
        <span className="relative inline-flex size-12 shrink-0 items-center justify-center rounded-2xl bg-page">
          {pulsing && <span className="absolute inset-0 animate-ping-slow rounded-2xl bg-present/40" />}
          <Icon className="relative size-6 text-ink" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold text-ink">{gate.name}</h2>
            <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', gate.active ? 'bg-[rgb(10_172_35/0.10)] text-ink' : 'bg-black/[0.06] text-ink-2')}>
              <span className={cx('size-1.5 rounded-full', gate.active ? 'bg-present' : 'bg-pending')} aria-hidden />
              {gate.active ? 'On' : 'Off'}
            </span>
          </div>
          <p className="mt-0.5 text-[13px] text-ink-2">
            {gate.kind === 'gate' ? 'Entry gate' : 'Classroom'} · Room {gate.roomId}
          </p>
          {gate.location && (
            <p className="mt-0.5 flex items-center gap-1 text-[13px] text-ink-2">
              <MapPin className="size-3 shrink-0" aria-hidden /> <span className="truncate">{gate.location}</span>
            </p>
          )}
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-page px-3 py-2.5">
          <dt className="text-xs font-medium text-ink-2">Check-ins today</dt>
          <dd className="mt-1 text-xl font-semibold text-ink">{gate.checkinsToday}</dd>
        </div>
        <div className="rounded-xl bg-page px-3 py-2.5">
          <dt className="text-xs font-medium text-ink-2">Last check-in</dt>
          <dd className="mt-1 truncate text-[15px] font-semibold text-ink">{relative(gate.lastCheckinAt, now)}</dd>
        </div>
      </dl>
      {gate.keyIssued ? (
        <p className="mt-3 text-xs text-ink-2">
          Key fingerprint <code className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-ink">{gate.keyFingerprint}</code>
          <span className="ml-1">(the ESP32 prints the same with “show”)</span>
        </p>
      ) : (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-[rgb(251_179_21/0.14)] px-3 py-2.5 text-[13px] text-ink">
          <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <b>Beacon not set up yet.</b> Plug the ESP32 in by USB and choose Set up beacon: phones are refused until the ESP32 has this gate’s key.
          </span>
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
        <Button size="sm" variant={gate.keyIssued ? 'secondary' : 'primary'} icon={KeyRound} onClick={() => setConfirmKey(true)}>
          Set up beacon
        </Button>
        {demo && gate.active && (
          <Button size="sm" icon={Bluetooth} loading={test.isPending} onClick={() => test.mutate()}>
            Test check-in
          </Button>
        )}
        <Button size="sm" variant="ghost" icon={Power} loading={toggle.isPending} onClick={() => toggle.mutate()}>
          {gate.active ? 'Switch off' : 'Switch on'}
        </Button>
      </div>

      <Modal
        open={confirmKey}
        onClose={() => setConfirmKey(false)}
        title={`Set up the beacon for ${gate.name}`}
        subtitle="This makes a new secret key for the gate. The ESP32 must then be set up with it, and the old key stops working right away."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmKey(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={newKey.isPending} onClick={() => newKey.mutate()}>
              Create key
            </Button>
          </>
        }
      >
        <p className="flex items-start gap-2 text-sm text-ink-2">
          <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0 text-ink" aria-hidden />
          Have the ESP32 plugged into this computer by USB before you continue: the key is shown only once.
        </p>
      </Modal>
    </section>
  );
}

function KeyModal({ data, onClose }: { data: (NewKey & { name: string }) | null; onClose: () => void }) {
  return (
    <Modal
      open={data !== null}
      onClose={onClose}
      wide
      title={data ? `Set up the ESP32 for ${data.name}` : ''}
      subtitle="Shown only once. Close this window and the key cannot be seen again (you can always make a new one)."
      footer={
        <Button variant="primary" onClick={onClose}>
          I’ve set it up
        </Button>
      }
    >
      {data && (
        <ol className="space-y-5 text-sm">
          <Step n={1} title="Plug the ESP32 into this computer by USB">
            Close any browser tab that is connected to it (ESP web flasher or serial console), because only one program can use the port.
          </Step>
          <Step n={2} title="Open PowerShell in your Downloads folder and run">
            <div className="mt-2 rounded-xl bg-[#111] p-3 font-mono text-[12px] leading-relaxed break-all text-white/90">{data.provisionCommand}</div>
            <div className="mt-2 flex items-center gap-2">
              <CopyButton text={data.provisionCommand} label="Copy command" />
              <span className="text-xs text-ink-2">Needs provision-beacon.ps1 in the same folder. It asks for the Wi-Fi password itself.</span>
            </div>
          </Step>
          <Step n={3} title="Check the fingerprint">
            The script ends by printing the beacon’s settings. Its key fingerprint must read{' '}
            <code className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono font-semibold text-ink">{data.keyFingerprint}</code>. The LED then blinks slowly: the beacon is live.
          </Step>
        </ol>
      )}
    </Modal>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-xs font-semibold text-white">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">{title}</p>
        <div className="mt-1 text-ink-2">{children}</div>
      </div>
    </li>
  );
}

function AddGate({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (k: NewKey, name: string) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', kind: 'gate', location: '' });
  const add = useMutation({
    mutationFn: () => api.send<NewKey>('/v1/admin/gates', 'POST', form),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      onCreated(r.data, form.name);
      setForm({ name: '', kind: 'gate', location: '' });
      add.reset();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a gate"
      subtitle="You’ll get the set-up command for its ESP32 next."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-gate" loading={add.isPending}>
            Add gate
          </Button>
        </>
      }
    >
      <form id="add-gate" onSubmit={submit} className="space-y-4">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="South Gate" required minLength={2} maxLength={60} />
        </Field>
        <Field label="Type" hint="Entry gates mark students present. Classroom beacons add extra check-ins during the day.">
          <Select value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>
            <option value="gate">Entry gate</option>
            <option value="classroom">Classroom</option>
          </Select>
        </Field>
        <Field label="Where is it? (optional)">
          <Input value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} placeholder="Near the lifts, ground floor" maxLength={80} />
        </Field>
        {add.isError && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-bad-text">{add.error instanceof Error ? add.error.message : 'Could not add'}</p>}
      </form>
    </Modal>
  );
}

function HowItWorks() {
  const steps = [
    { icon: Radio, title: 'The beacon broadcasts', text: 'The ESP32 at the gate sends a Bluetooth signal with a code that changes every 30 seconds.' },
    { icon: Bluetooth, title: 'The phone hears it', text: 'The student’s phone app notices the beacon in the background, even with the screen off.' },
    { icon: KeyRound, title: 'The server checks the code', text: 'Only the live code for that gate is accepted, so a screenshot or a code sent by a friend fails.' },
    { icon: DoorOpen, title: 'Marked present', text: 'The student shows up on the Today page within a second, as present or late.' },
  ];
  return (
    <section className="mt-8">
      <h2 className="text-[15px] font-semibold text-ink">How a check-in works</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.title} className="card p-4">
            <div className="flex items-center gap-2">
              <span className="inline-flex size-8 items-center justify-center rounded-xl bg-page">
                <s.icon className="size-4 text-ink" aria-hidden />
              </span>
              <span className="text-xs font-semibold text-ink-2">Step {i + 1}</span>
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">{s.title}</p>
            <p className="mt-1 text-[13px] text-ink-2">{s.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
