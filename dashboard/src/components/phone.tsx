// "Can a student's phone reach this laptop?" The address to type into the app, plus what blocks phones (on Windows + WSL).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleQuestionMark, CircleX, Globe, MonitorSmartphone, RefreshCw, SquareTerminal } from 'lucide-react';
import { useState } from 'react';

import { api } from '../lib/api';
import type { PhoneAccess } from '../lib/types';
import { Button, CopyButton, cx } from './ui';

export const EXPOSE_COMMAND = 'powershell -ExecutionPolicy Bypass -File expose-server.ps1';

export function usePhoneAccess() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['phone-access'], queryFn: () => api.get<PhoneAccess>('/v1/admin/phone-access'), refetchInterval: 60_000 });
  const [checking, setChecking] = useState(false);
  const recheck = async () => {
    setChecking(true);
    try {
      const fresh = await api.get<PhoneAccess>('/v1/admin/phone-access?fresh=1');
      queryClient.setQueryData(['phone-access'], fresh);
      void queryClient.invalidateQueries({ queryKey: ['setup'] });
    } finally {
      setChecking(false);
    }
  };
  return { ...q, recheck, checking };
}

export function AccessStatus({ access }: { access: PhoneAccess }) {
  const [label, Icon, tone] =
    access.ready === true
      ? (['Phones can connect', CircleCheck, 'bg-[rgb(10_172_35/0.10)] text-good-text'] as const)
      : access.ready === false
        ? (['Phones can’t connect yet', CircleX, 'bg-[rgb(220_60_61/0.10)] text-bad-text'] as const)
        : (['Test from a phone', CircleQuestionMark, 'bg-black/[0.05] text-ink'] as const);
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold', tone)}>
      <Icon className="size-3.5" aria-hidden /> {label}
    </span>
  );
}

/** The address students type, the checks, and how to fix what fails. */
export function PhoneAccessPanel({ access, onRecheck, checking }: { access: PhoneAccess; onRecheck: () => void; checking: boolean }) {
  const failing = access.checks.filter((c) => !c.ok);
  const needsScript = failing.some((c) => c.id === 'forward' || c.id === 'firewall');
  return (
    <div className="space-y-4">
      <div>
        <p className="text-[13px] font-medium text-ink">Server address</p>
        {access.address ? (
          <>
            <div className="mt-1.5 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-xl bg-page px-3 py-2 font-mono text-xl font-semibold tracking-tight text-ink">{access.address}</code>
              <CopyButton text={access.address} />
            </div>
            <p className="mt-1.5 text-xs text-ink-2">Students type this into the app’s Server address box. The app adds the rest ({access.url}).</p>
          </>
        ) : (
          <p className="mt-1 text-sm text-bad-text">No network address found. Connect this laptop to the same Wi-Fi as the phones.</p>
        )}
      </div>

      <ul className="space-y-2.5" aria-label="Phone access checks">
        {access.checks.map((c) => (
          <li key={c.id} className="flex items-start gap-2.5">
            {c.ok ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-present" aria-label="OK" />
            ) : (
              <CircleX className="mt-0.5 size-4 shrink-0 text-absent" aria-label="Not yet" />
            )}
            <div className="min-w-0 text-sm">
              <p className="font-medium text-ink">{c.title}</p>
              <p className="text-xs break-words text-ink-2">{c.detail}</p>
            </div>
          </li>
        ))}
      </ul>

      {needsScript && (
        <div className="rounded-xl border border-black/10 bg-[#fbfbfc] p-3.5">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
            <SquareTerminal className="size-4" aria-hidden /> Fix it once on Windows
          </p>
          <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-xs text-ink-2">
            <li>
              Start menu → type <b className="text-ink">PowerShell</b> → right-click → <b className="text-ink">Run as administrator</b>.
            </li>
            <li>
              Go to the folder with <code className="font-mono">expose-server.ps1</code> (your Downloads): <code className="font-mono text-ink">cd $HOME\Downloads</code>
            </li>
            <li>Run this, and answer Y if it asks to make your Wi-Fi Private:</li>
          </ol>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg bg-white px-2.5 py-1.5 font-mono text-[12px] text-ink ring-1 ring-black/10">{EXPOSE_COMMAND}</code>
            <CopyButton text={EXPOSE_COMMAND} />
          </div>
          <p className="mt-2 text-xs text-ink-2">Run it again after restarting the laptop: WSL can get a new address.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={RefreshCw} loading={checking} onClick={onRecheck}>
          Check again
        </Button>
        <span className="text-xs text-ink-2">
          Checked {new Date(access.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
        </span>
      </div>

      {access.testUrl && (
        <p className="flex items-start gap-2 text-xs text-ink-2">
          <Globe className="mt-0.5 size-3.5 shrink-0 text-ink" aria-hidden />
          <span>
            <b className="text-ink">Test from the phone:</b> open <code className="font-mono text-ink">{access.testUrl}</code> in its browser. If this
            dashboard’s sign-in page appears, the app will connect.{' '}
            {access.environment === 'public'
              ? 'If not, check the phone has internet access, and that the server is running.'
              : 'If not, check the phone is on the same Wi-Fi, not mobile data.'}
          </span>
        </p>
      )}
      {access.environment !== 'public' && (
      <p className="flex items-start gap-2 text-xs text-ink-2">
        <MonitorSmartphone className="mt-0.5 size-3.5 shrink-0 text-ink" aria-hidden />
        <span>
          Android emulator on this laptop: use <code className="font-mono text-ink">{access.emulatorAddress}</code> instead.
        </span>
      </p>
      )}
    </div>
  );
}
