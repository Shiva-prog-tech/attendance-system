import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bluetooth, BluetoothSearching, Check, Clock, DoorOpen, KeyRound, MapPin, Plus, Power, Radio, School, SignalMedium, TriangleExclamationPoint } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { useToast } from '../components/toast';
import { Button, EmptyState, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, cx } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { BeaconLink, BluetoothError, bluetoothSupport, pickBeacon } from '../lib/bluetooth';
import { relative } from '../lib/format';
import { useNow } from '../lib/hooks';
import { useLive } from '../lib/live';
import type { BeaconSummary, Gate, GateBeacon, Me, SyncConfirmed, SyncPrepared } from '../lib/types';

type SyncTarget = { roomId: number; name: string };

export function Gates({ me }: { me: Me }) {
  const q = useQuery({ queryKey: ['gates'], queryFn: () => api.get<Gate[]>('/v1/admin/gates'), refetchInterval: 30_000 });
  const [adding, setAdding] = useState(false);
  const [syncFor, setSyncFor] = useState<SyncTarget | null>(null);

  return (
    <div>
      <PageHeader
        title="Gates & beacons"
        subtitle="Each gate has an ESP32 beacon that broadcasts a code which changes every 30 seconds. Phones near it check the student in. Beacons are set up by Bluetooth: no cable, nothing to type."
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
            Add the first gate, then press Sync near its ESP32.
          </EmptyState>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((g) => (
            <GateCard key={g.roomId} gate={g} onSync={() => setSyncFor({ roomId: g.roomId, name: g.name })} demo={me.demoMode} />
          ))}
        </div>
      )}

      <HowItWorks />
      <AddGate open={adding} onClose={() => setAdding(false)} onCreated={(target) => (setAdding(false), setSyncFor(target))} />
      <SyncModal target={syncFor} onClose={() => setSyncFor(null)} />
    </div>
  );
}

const CLOCK_WARN_MS = 10_000;

function BeaconLine({ beacon, now }: { beacon: GateBeacon; now: number }) {
  const offset = beacon.clockOffsetMs;
  const drift = offset !== null && Math.abs(offset) > CLOCK_WARN_MS;
  return (
    <div className="mt-3 rounded-xl bg-page px-3 py-2.5 text-[13px]">
      <p className="flex items-center gap-2 font-medium text-ink">
        <Bluetooth className="size-3.5 shrink-0" aria-hidden />
        <span className="font-mono">{beacon.name}</span>
        <span className="font-normal text-ink-2">· synced {relative(beacon.syncedAt, now)}</span>
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-2">
        <span>Firmware {beacon.firmware || '?'}</span>
        <span className="inline-flex items-center gap-1">
          <Clock className="size-3" aria-hidden />
          {beacon.rtc ? 'Clock module fitted' : 'No clock module'}
        </span>
      </p>
      {drift && (
        <p className="mt-1.5 text-xs font-medium text-bad-text">Its clock was {Math.round(Math.abs(offset!) / 1000)} s off at the last Sync. Press Sync to correct it.</p>
      )}
      {!beacon.rtc && <p className="mt-1.5 text-xs text-ink-2">After a power cut it stays silent until you press Sync again (a DS3231 clock module avoids this).</p>}
    </div>
  );
}

function GateCard({ gate, onSync, demo }: { gate: Gate; onSync: () => void; demo: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { gatePulse } = useLive();
  const now = useNow(5_000);
  const pulsing = !!gatePulse[gate.roomId] && now - gatePulse[gate.roomId]! < 4_000;
  const Icon = gate.kind === 'gate' ? DoorOpen : School;
  const [rangeOpen, setRangeOpen] = useState(false);

  const toggle = useMutation({
    mutationFn: () => api.send(`/v1/admin/gates/${gate.roomId}`, 'PATCH', { active: !gate.active }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      toast({ tone: 'success', title: gate.active ? `${gate.name} switched off` : `${gate.name} switched on`, description: gate.active ? 'Check-ins from this beacon are refused.' : undefined });
    },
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

      {gate.health && (
        <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl bg-[rgb(251_179_21/0.14)] px-3 py-2.5 text-[13px] text-ink">
          <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{gate.health.message}</span>
        </p>
      )}
      <dl className="mt-5 grid grid-cols-3 gap-3">
        <div className="rounded-xl bg-page px-3 py-2.5">
          <dt className="text-xs font-medium text-ink-2">Check-ins today</dt>
          <dd className="mt-1 text-xl font-semibold text-ink">{gate.checkinsToday}</dd>
        </div>
        <div className="rounded-xl bg-page px-3 py-2.5" title="Phones that heard this beacon in the last few minutes. Compare with a headcount.">
          <dt className="text-xs font-medium text-ink-2">In the room</dt>
          <dd className="mt-1 text-xl font-semibold text-ink">{gate.inRoomNow}</dd>
        </div>
        <div className="rounded-xl bg-page px-3 py-2.5">
          <dt className="text-xs font-medium text-ink-2">Last check-in</dt>
          <dd className="mt-1 truncate text-[15px] font-semibold text-ink">{relative(gate.lastCheckinAt, now)}</dd>
        </div>
      </dl>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-2">
        <SignalMedium className="size-3.5 shrink-0" aria-hidden />
        {gate.minRssi === null ? 'Any signal accepted' : `Signal ${gate.minRssi} dBm or stronger`}
        {' · '}
        {gate.txPower === null ? 'beacon power unchanged' : `beacon power ${gate.txPower} dBm`}
      </p>
      {gate.beacon && gate.keyIssued ? (
        <BeaconLine beacon={gate.beacon} now={now} />
      ) : (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-[rgb(251_179_21/0.14)] px-3 py-2.5 text-[13px] text-ink">
          <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <b>No beacon set up yet.</b> Power the ESP32 near this gate, press <b>Sync</b> and pick its name (IMS-…). Phones are refused until a beacon has this gate’s key.
          </span>
        </p>
      )}
      <p className="mt-3 text-xs text-ink-2">
        Key fingerprint <code className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-ink">{gate.keyFingerprint}</code>
        <span className="ml-1">(the beacon’s “show” over USB prints the same)</span>
      </p>

      <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
        <Button size="sm" variant={gate.beacon ? 'secondary' : 'primary'} icon={Bluetooth} onClick={onSync}>
          Sync
        </Button>
        {demo && gate.active && (
          <Button size="sm" icon={Radio} loading={test.isPending} onClick={() => test.mutate()}>
            Test check-in
          </Button>
        )}
        <Button size="sm" variant="ghost" icon={SignalMedium} onClick={() => setRangeOpen(true)}>
          Range
        </Button>
        <Button size="sm" variant="ghost" icon={Power} loading={toggle.isPending} onClick={() => toggle.mutate()}>
          {gate.active ? 'Switch off' : 'Switch on'}
        </Button>
      </div>
      <RangeModal gate={gate} open={rangeOpen} onClose={() => setRangeOpen(false)} />
    </section>
  );
}

// --- how far the gate reaches: the weakest signal accepted, and the beacon's power ----------------------------
const RSSI_CHOICES = [-60, -65, -70, -75, -80, -85, -90, -95];
const TX_CHOICES: { value: number; label: string }[] = [
  { value: -12, label: '-12 dBm: smallest (one small room)' },
  { value: -9, label: '-9 dBm' },
  { value: -6, label: '-6 dBm: normal (the beacon’s default)' },
  { value: -3, label: '-3 dBm' },
  { value: 0, label: '0 dBm' },
  { value: 3, label: '3 dBm' },
  { value: 6, label: '6 dBm' },
  { value: 9, label: '9 dBm: largest (big hall)' },
];

function RangeModal({ gate, open, onClose }: { gate: Gate; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [minRssi, setMinRssi] = useState(gate.minRssi === null ? '' : String(gate.minRssi));
  const [txPower, setTxPower] = useState(gate.txPower === null ? '' : String(gate.txPower));
  useEffect(() => {
    if (!open) return;
    setMinRssi(gate.minRssi === null ? '' : String(gate.minRssi));
    setTxPower(gate.txPower === null ? '' : String(gate.txPower));
  }, [open, gate.minRssi, gate.txPower]);
  const save = useMutation({
    mutationFn: () =>
      api.send(`/v1/admin/gates/${gate.roomId}`, 'PATCH', { minRssi: minRssi === '' ? null : Number(minRssi), txPower: txPower === '' ? null : Number(txPower) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      const powerChanged = (txPower === '' ? null : Number(txPower)) !== gate.txPower;
      toast({ tone: 'success', title: 'Range saved', description: powerChanged ? 'Press Sync near the beacon to apply the new power.' : 'Phones use the new limit from their next check-in.' });
      onClose();
    },
    onError: (err) => toast({ tone: 'error', title: 'Could not save', description: err instanceof Error ? err.message : undefined }),
  });
  const s = gate.signal;
  // No value is suggested from past check-ins: before a limit was set they include readings from outside the room,
  // which would pull any suggestion too low. The limit comes from measuring inside and outside with a phone.
  const limit = minRssi === '' ? null : Number(minRssi);
  const power = txPower === '' ? null : Number(txPower);
  const tooStrict = limit !== null && s !== null && s.count >= 5 && limit > s.median;
  const powerChanging = power !== gate.txPower;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Range of ${gate.name}`}
      subtitle="Stops check-ins from the corridor or the next room."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-5 text-sm">
        <Field
          label="Weakest signal accepted"
          hint="Phones further away than this are not checked in. The server checks it too, so changing the app does not help."
        >
          <Select value={minRssi} onChange={(e) => setMinRssi(e.target.value)}>
            <option value="">Any signal (no limit)</option>
            {RSSI_CHOICES.map((v) => (
              <option key={v} value={v}>
                {v} dBm
              </option>
            ))}
          </Select>
        </Field>
        <div className="rounded-xl bg-page px-3 py-2.5 text-[13px] text-ink-2">
          <b className="text-ink">Measure, then choose.</b> Phones judge the signal on its median over 10 seconds (app 0.1.5 or newer), so one stray strong reading in the
          corridor does not count.
          <ol className="mt-1.5 list-decimal space-y-0.5 pl-5">
            <li>Open the app’s home screen on a phone at the back bench and wait 10 seconds: note <b className="text-ink">Signal (10 s median)</b>.</li>
            <li>Do the same just outside the door, and in the next room.</li>
            <li>Choose a value between the two, a little below the back-bench value: phones differ by up to 10 dB.</li>
            <li>Check it: <b className="text-ink">Counts for check-in</b> must say Yes on the back bench and No outside.</li>
          </ol>
          {s ? (
            <span className="mt-1.5 block">
              Accepted check-ins in the last 7 days ({s.count}): typical {s.median} dBm, weakest {s.weakest} dBm. Before a limit was set these include readings from outside.
            </span>
          ) : null}
        </div>
        {tooStrict ? (
          <p className="rounded-xl bg-late/10 px-3 py-2.5 text-[13px] text-late-text">
            {limit} dBm is stronger than most check-ins this week (typical {s!.median} dBm). Phones in the room may be refused: check it on the back bench before relying on it.
          </p>
        ) : null}
        <Field label="Beacon power" hint="Lower power shrinks the area where phones hear the beacon at all. Applied when you next press Sync near the beacon.">
          <Select value={txPower} onChange={(e) => setTxPower(e.target.value)}>
            <option value="">Keep the beacon’s current power</option>
            {TX_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </Field>
        {powerChanging && limit !== null ? (
          <p className="rounded-xl bg-late/10 px-3 py-2.5 text-[13px] text-late-text">
            Changing the power changes every reading. Save, press Sync near the beacon, measure again with the app, then set the limit.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

// --- Sync ------------------------------------------------------------------------------------------------

const STEPS = [
  { id: 'connecting', label: 'Connect to the beacon' },
  { id: 'reading', label: 'Ask who it is' },
  { id: 'preparing', label: 'Server seals the settings for this beacon' },
  { id: 'sending', label: 'Send them over Bluetooth' },
  { id: 'applying', label: 'Beacon checks and saves them' },
  { id: 'confirming', label: 'Server checks the beacon’s answer' },
] as const;
type StepId = (typeof STEPS)[number]['id'];

type Phase =
  | { kind: 'idle' }
  | { kind: 'running'; step: StepId; progress: number }
  | { kind: 'ask'; message: string; beacon: BeaconSummary | null }
  | { kind: 'done'; result: SyncConfirmed }
  | { kind: 'error'; message: string };

const MOVE_REASONS = new Set(['beacon_in_use', 'gate_has_beacon']);

function SyncModal({ target, onClose }: { target: SyncTarget | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [beacon, setBeacon] = useState<BeaconSummary | null>(null);
  const link = useRef<BeaconLink | null>(null);
  const support = bluetoothSupport();

  // A fresh start every time the window opens; drop the Bluetooth link when it closes.
  useEffect(() => {
    setPhase({ kind: 'idle' });
    setBeacon(null);
    return () => {
      link.current?.close();
      link.current = null;
    };
  }, [target]);

  if (!target) return null;
  const busy = phase.kind === 'running';

  const run = async (confirm: boolean) => {
    const l = link.current;
    if (!l) return;
    const step = (s: StepId, progress = 0) => setPhase({ kind: 'running', step: s, progress });
    try {
      step('connecting');
      await l.open();
      step('reading');
      const info = await l.readInfo();
      step('preparing');
      const prepared = (await api.send<SyncPrepared>('/v1/admin/beacons/prepare', 'POST', { roomId: target.roomId, info, confirm })).data;
      setBeacon(prepared.beacon);
      step('sending');
      await l.sendPackage(prepared.package, (f) => step('sending', f));
      step('applying');
      const result = await l.waitResult();
      step('confirming');
      const done = (await api.send<SyncConfirmed>('/v1/admin/beacons/confirm', 'POST', { syncId: prepared.syncId, result })).data;
      l.close();
      setPhase({ kind: 'done', result: done });
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['setup'] });
      toast({ tone: 'success', title: `${done.beacon.name} is set up for ${done.gate}` });
    } catch (e) {
      const data = e instanceof ApiError ? (e.data as { reason?: string; beacon?: BeaconSummary } | null) : null;
      if (e instanceof ApiError && e.status === 409 && data?.reason && MOVE_REASONS.has(data.reason)) {
        setBeacon(data.beacon ?? null);
        setPhase({ kind: 'ask', message: e.message, beacon: data.beacon ?? null }); // keep the link open for "Yes"
        return;
      }
      if (e instanceof ApiError && data?.beacon) setBeacon(data.beacon);
      l.close();
      setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };

  const choose = async () => {
    // pickBeacon must be the first thing after the click: browsers show the list only in direct answer to it.
    let device;
    try {
      device = await pickBeacon();
    } catch (e) {
      if (e instanceof BluetoothError && e.kind === 'cancelled') return;
      setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    link.current?.close();
    link.current = new BeaconLink(device);
    await run(false);
  };

  const close = () => {
    if (!busy) onClose();
  };

  let footer: ReactNode;
  if (phase.kind === 'done') {
    footer = (
      <Button variant="primary" onClick={onClose}>
        Done
      </Button>
    );
  } else if (phase.kind === 'ask') {
    footer = (
      <>
        <Button variant="ghost" onClick={() => (link.current?.close(), setPhase({ kind: 'idle' }))}>
          No, cancel
        </Button>
        <Button variant="primary" onClick={() => void run(true)}>
          Yes, continue
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" icon={BluetoothSearching} loading={busy} disabled={support !== 'ok'} onClick={() => void choose()}>
          {phase.kind === 'error' ? 'Try again' : 'Choose beacon'}
        </Button>
      </>
    );
  }

  return (
    <Modal open onClose={close} title={`Sync the beacon for ${target.name}`} subtitle="Gives the beacon this gate’s room, key and the exact time, over Bluetooth." footer={footer}>
      {support !== 'ok' ? (
        <Unsupported reason={support} />
      ) : phase.kind === 'idle' ? (
        <ol className="space-y-3 text-sm text-ink-2">
          <Hint n={1}>Power the ESP32 and stand within a few metres of it.</Hint>
          <Hint n={2}>
            Press <b className="text-ink">Choose beacon</b> and pick its name in the list your browser shows. Names start with <span className="font-mono text-ink">IMS-</span>, for example{' '}
            <span className="font-mono text-ink">IMS-7F3A</span>. Write the name on a sticker on the beacon.
          </Hint>
          <Hint n={3}>Wait a few seconds. The room key goes inside a sealed package that only that beacon can open: this page never sees it.</Hint>
        </ol>
      ) : (
        <div className="space-y-4">
          {beacon && <BeaconCard beacon={beacon} />}
          {phase.kind === 'running' && <StepList current={phase.step} progress={phase.progress} />}
          {phase.kind === 'ask' && (
            <p className="flex items-start gap-2 rounded-xl bg-[rgb(251_179_21/0.14)] px-3 py-2.5 text-sm text-ink">
              <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{phase.message}</span>
            </p>
          )}
          {phase.kind === 'error' && <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-bad-text">{phase.message}</p>}
          {phase.kind === 'done' && (
            <div className="rounded-xl bg-[rgb(10_172_35/0.10)] px-3 py-3 text-sm text-ink">
              <p className="flex items-center gap-2 font-semibold">
                <Check className="size-4 text-present" aria-hidden /> {phase.result.beacon.name} is set up for {phase.result.gate}
              </p>
              <p className="mt-1 text-ink-2">
                It confirmed key fingerprint <code className="font-mono text-ink">{phase.result.keyFingerprint}</code> and now broadcasts for room {phase.result.roomId}. Its light stays on.
              </p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function Hint({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-xs font-semibold text-white">{n}</span>
      <span className="min-w-0 flex-1 pt-0.5">{children}</span>
    </li>
  );
}

const STATE_TEXT: Record<BeaconSummary['state'], string> = {
  'needs-sync': 'Never synced',
  'waiting-for-time': 'Clock not set (power cut?)',
  advertising: 'Broadcasting',
};

function BeaconCard({ beacon }: { beacon: BeaconSummary }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
      <span className="inline-flex size-9 items-center justify-center rounded-xl bg-page">
        <Bluetooth className="size-4 text-ink" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 text-[13px]">
        <p className="font-mono font-semibold text-ink">{beacon.name}</p>
        <p className="text-ink-2">
          {STATE_TEXT[beacon.state]}
          {beacon.room !== null && ` · room ${beacon.room}`} · firmware {beacon.firmware || '?'}
          {beacon.rtc && ' · clock module'}
        </p>
      </div>
    </div>
  );
}

function StepList({ current, progress }: { current: StepId; progress: number }) {
  const at = STEPS.findIndex((s) => s.id === current);
  return (
    <ol className="space-y-2 text-sm">
      {STEPS.map((s, i) => (
        <li key={s.id} className={cx('flex items-center gap-2.5', i > at ? 'text-ink-2/70' : 'text-ink')}>
          <span
            className={cx(
              'inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
              i < at ? 'bg-present text-white' : i === at ? 'bg-ink text-white' : 'bg-black/[0.06]',
            )}
            aria-hidden
          >
            {i < at ? <Check className="size-3" /> : i + 1}
          </span>
          <span className={cx(i === at && 'font-medium')}>
            {s.label}
            {i === at && s.id === 'sending' && progress > 0 && <span className="ml-1 text-ink-2 tnum">{Math.round(progress * 100)}%</span>}
            {i === at && <span className="ml-1 inline-block animate-pulse text-ink-2">…</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Unsupported({ reason }: { reason: 'insecure' | 'unsupported' }) {
  return (
    <div className="space-y-2 text-sm text-ink-2">
      <p className="flex items-start gap-2 rounded-xl bg-[rgb(251_179_21/0.14)] px-3 py-2.5 text-ink">
        <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          {reason === 'insecure'
            ? 'Bluetooth only works on the dashboard’s https:// address (or on localhost). Open the https:// address and try again.'
            : 'This browser cannot use Bluetooth.'}
        </span>
      </p>
      <p>
        Open the dashboard in <b className="text-ink">Chrome</b> or <b className="text-ink">Edge</b> on a laptop with Bluetooth (Windows or Mac) or on an Android phone. iPhone browsers and
        Firefox cannot do this.
      </p>
    </div>
  );
}

function AddGate({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (target: SyncTarget) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', kind: 'gate', location: '' });
  const add = useMutation({
    mutationFn: () => api.send<{ roomId: number; keyFingerprint: string }>('/v1/admin/gates', 'POST', form),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['gates'] });
      void queryClient.invalidateQueries({ queryKey: ['day'] });
      onCreated({ roomId: r.data.roomId, name: form.name });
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
      subtitle="Next you’ll sync its beacon over Bluetooth."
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
    { icon: Bluetooth, title: 'Sync once', text: 'Staff press Sync near the beacon. The server sends the room key sealed for that one beacon: nobody sees it.' },
    { icon: Radio, title: 'The beacon broadcasts', text: 'The ESP32 at the gate sends a Bluetooth signal with a code that changes every 30 seconds.' },
    { icon: KeyRound, title: 'The server checks the code', text: 'The student’s phone hears it and sends it. Only the live code for that gate is accepted.' },
    { icon: DoorOpen, title: 'Marked present', text: 'The student shows up on the Today page within a second, as present or late.' },
  ];
  return (
    <section className="mt-8">
      <h2 className="text-[15px] font-semibold text-ink">How it works</h2>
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
