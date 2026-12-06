// Today page, until the first real check-in: the four steps from an empty database to a student marked present.
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Check, Footprints, KeyRound, UserPlus, Wifi } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { api } from '../lib/api';
import { plural } from '../lib/format';
import type { Setup } from '../lib/types';
import { AccessStatus, usePhoneAccess } from './phone';
import { Button, cx } from './ui';

export function useSetup() {
  return useQuery({ queryKey: ['setup'], queryFn: () => api.get<Setup>('/v1/admin/setup'), refetchInterval: 30_000 });
}

const MISSING = { network: 'a Wi-Fi connection', forward: 'the port forward', firewall: 'the firewall rule' } as const;

const linkBtn =
  'inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/10 bg-white px-3 text-[13px] font-medium text-ink hover:bg-black/[0.03]';
const primaryBtn = 'inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[13px] font-medium text-white hover:bg-ink/90';

export function GetStarted({ setup }: { setup: Setup }) {
  const phone = usePhoneAccess();
  const access = phone.data ?? setup.phone;
  const issued = setup.gates.filter((g) => g.keyIssued);
  const address = access.address ?? '…';

  const steps: { done: boolean; icon: typeof Check; title: string; done_: ReactNode; body: ReactNode; action?: ReactNode }[] = [
    {
      done: setup.students > 0,
      icon: UserPlus,
      title: 'Add your students',
      done_: `${plural(setup.students, 'student')} added. Add more any time on the Students page.`,
      body: 'Each student gets a 6-digit access code for the phone app. It is shown once, so note it down or hand it over straight away.',
      action: (
        <Link to="/students?add=1" className={primaryBtn}>
          <UserPlus className="size-3.5" aria-hidden /> Add student
        </Link>
      ),
    },
    {
      done: issued.length > 0,
      icon: KeyRound,
      title: 'Set up the gate beacon',
      done_: `Key created for ${issued.map((g) => g.name).join(', ')}. The ESP32 must have been set up with that command.`,
      body: (
        <>
          Plug the ESP32 into this laptop by USB. On the Gates page choose <b className="text-ink">Set up beacon</b>, then run the command it shows in
          PowerShell from your Downloads folder (close any browser tab that is connected to the ESP32 first).
        </>
      ),
      action: (
        <Link to="/gates" className={primaryBtn}>
          Open Gates <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ),
    },
    {
      done: access.ready === true || access.environment === 'public',
      icon: Wifi,
      title: access.environment === 'public' ? 'Let phones reach the server' : 'Let phones reach this laptop',
      done_:
        access.environment === 'public'
          ? `Phones on any network (Wi-Fi or mobile data) can reach ${address}.`
          : `Phones on the same Wi-Fi can reach ${address}.`,
      body:
        access.ready === false ? (
          <>
            Still missing: {access.checks.filter((c) => !c.ok).map((c) => MISSING[c.id]).join(' and ')}. Run{' '}
            <code className="font-mono text-ink">expose-server.ps1</code> once in PowerShell as administrator. Settings shows each step.
          </>
        ) : (
          <>
            Open <code className="font-mono text-ink">{access.testUrl}</code> in the phone’s browser. If this dashboard’s sign-in page appears, the app
            will connect.
          </>
        ),
      action: (
        <>
          <Link to="/settings#phone-access" className={linkBtn}>
            Show me <ArrowRight className="size-3.5" aria-hidden />
          </Link>
          <Button size="sm" variant="ghost" loading={phone.checking} onClick={() => void phone.recheck()}>
            Check again
          </Button>
        </>
      ),
    },
    {
      done: setup.firstCheckin !== null,
      icon: Footprints,
      title: 'Sign in on a phone and walk in',
      done_: 'The first check-in arrived.',
      body: (
        <>
          Install the IMS Attendance app. Type the server address <code className="rounded bg-black/[0.05] px-1 font-mono font-semibold text-ink">{address}</code>, the
          student ID and access code. Allow Nearby devices, Location (<i>all the time</i>, precise) and Notifications. Then walk past the beacon: the
          student appears here within seconds.
        </>
      ),
    },
  ];
  const current = steps.findIndex((s) => !s.done);
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <section className="card mb-5 overflow-hidden" aria-labelledby="get-started">
      <div className="flex flex-col gap-3 px-5 pt-5 sm:flex-row sm:items-start sm:justify-between sm:px-6 sm:pt-6">
        <div>
          <h2 id="get-started" className="text-lg font-semibold tracking-tight text-ink">
            Get ready for a real test
          </h2>
          <p className="mt-0.5 text-sm text-ink-2">Four steps from an empty system to a student marked present by walking in.</p>
        </div>
        <div className="flex items-center gap-3">
          <AccessStatus access={access} />
          <span className="text-sm font-medium text-ink tnum">{doneCount} of 4 done</span>
        </div>
      </div>
      <div className="mx-5 mt-4 flex h-1 gap-[2px] sm:mx-6" aria-hidden>
        {steps.map((s, i) => (
          <span key={i} className={cx('flex-1 rounded-full', s.done ? 'bg-present' : i === current ? 'bg-ink/30' : 'bg-black/[0.07]')} />
        ))}
      </div>
      <ol className="divide-y divide-line px-5 pb-2 sm:px-6">
        {steps.map((s, i) => {
          const isCurrent = i === current;
          return (
            <li key={s.title} className="flex gap-4 py-4">
              <span
                className={cx(
                  'mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                  s.done ? 'bg-present text-white' : isCurrent ? 'bg-ink text-white' : 'bg-black/[0.06] text-ink-2',
                )}
                aria-label={s.done ? 'Done' : `Step ${i + 1}`}
              >
                {s.done ? <Check className="size-4" aria-hidden /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cx('flex items-center gap-2 text-[15px] font-semibold', s.done || isCurrent ? 'text-ink' : 'text-ink-2')}>
                  <s.icon className="size-4 shrink-0" aria-hidden /> {s.title}
                </p>
                <p className="mt-1 text-sm text-ink-2">{s.done ? s.done_ : s.body}</p>
                {!s.done && s.action && <div className={cx('mt-3 flex flex-wrap items-center gap-2', !isCurrent && 'opacity-70')}>{s.action}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
