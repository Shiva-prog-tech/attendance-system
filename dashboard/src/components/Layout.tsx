import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, LayoutDashboard, LogOut, Radio, Settings as SettingsIcon, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';

import { api } from '../lib/api';
import { useLive } from '../lib/live';
import type { Me, Settings } from '../lib/types';
import { cx } from './ui';

const NAV = [
  { to: '/', label: 'Today', icon: LayoutDashboard, end: true },
  { to: '/students', label: 'Students', icon: Users },
  { to: '/reports', label: 'Reports', icon: ChartColumn },
  { to: '/gates', label: 'Gates', icon: Radio },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="#191919" />
      <path d="M10 24V9.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 22 9.5V24" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="16" cy="16" r="2.6" fill="#0aac23" />
    </svg>
  );
}

export function LiveBadge({ compact }: { compact?: boolean }) {
  const { connected, mode } = useLive();
  return (
    <span
      className={cx('inline-flex items-center gap-2 rounded-full text-[13px] font-medium', compact ? 'px-2 py-1' : 'px-3 py-1.5', connected ? 'bg-[rgb(10_172_35/0.10)] text-ink' : 'bg-black/[0.05] text-ink-2')}
      title={
        !connected
          ? 'Reconnecting to the server…'
          : mode === 'stream'
            ? 'Check-ins appear here the moment a student walks through a gate'
            : 'Check-ins appear here within a few seconds of a student walking through a gate'
      }
    >
      <span className="relative flex size-2">
        {connected && <span className="absolute inline-flex size-full animate-ping-slow rounded-full bg-present" />}
        <span className={cx('relative inline-flex size-2 rounded-full', connected ? 'bg-present' : 'bg-pending')} />
      </span>
      {connected ? 'Live' : 'Reconnecting…'}
    </span>
  );
}

export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/v1/admin/settings') });

  const signOut = async () => {
    await api.send('/v1/admin/logout', 'POST').catch(() => undefined);
    queryClient.clear();
    queryClient.setQueryData(['me'], null);
  };

  return (
    <div className="min-h-dvh lg:pl-64">
      {/* Sidebar (desktop) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-black/[0.07] bg-white lg:flex">
        <div className="flex items-center gap-3 px-5 pt-6 pb-5">
          <Logo />
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-tight text-ink">IMS Attendance</div>
            <div className="truncate text-xs text-ink-2">{settings?.schoolName ?? 'Gate check-in'}</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                cx(
                  'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors',
                  isActive ? 'bg-ink text-white shadow-sm' : 'text-ink-2 hover:bg-black/[0.04] hover:text-ink',
                )
              }
            >
              <item.icon className="size-[18px]" aria-hidden />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-3 border-t border-black/[0.06] p-4">
          <LiveBadge />
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-ink">{me.email}</div>
              <div className="text-xs text-ink-2">Staff{me.demoMode ? ' · demo mode' : ''}</div>
            </div>
            <button onClick={signOut} className="rounded-lg p-2 text-ink-2 hover:bg-black/[0.05] hover:text-ink" aria-label="Sign out" title="Sign out">
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Top bar (phones and tablets) */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-black/[0.07] bg-white/90 px-4 py-3 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2.5">
          <Logo size={30} />
          <span className="text-[15px] font-semibold tracking-tight">IMS Attendance</span>
        </div>
        <div className="flex items-center gap-1">
          <LiveBadge compact />
          <button onClick={signOut} className="rounded-lg p-2 text-ink-2 hover:bg-black/[0.05]" aria-label="Sign out">
            <LogOut className="size-4" />
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-4 pt-6 pb-28 sm:px-6 lg:px-10 lg:pt-9 lg:pb-12">{children}</main>

      {/* Bottom tabs (phones and tablets) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-black/[0.07] bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Main">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => cx('flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium', isActive ? 'text-ink' : 'text-ink-2')}
          >
            {({ isActive }) => (
              <>
                <span className={cx('flex h-7 w-12 items-center justify-center rounded-full', isActive && 'bg-ink text-white')}>
                  <item.icon className="size-[18px]" aria-hidden />
                </span>
                {item.label}
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
