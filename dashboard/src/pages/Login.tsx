import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bluetooth, CircleCheck, Smartphone } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { Logo } from '../components/Layout';
import { Button, Field, Input } from '../components/ui';
import { api } from '../lib/api';
import type { PublicInfo } from '../lib/types';

/** The picture on the left: phone passes the gate beacon, the name lands on the board. */
function GateScene() {
  const names = [
    { n: 'Priya Nair', t: '8:52 am', g: 'Main Gate' },
    { n: 'Rohan Mehta', t: '8:54 am', g: 'North Gate' },
    { n: 'Ananya Iyer', t: '8:57 am', g: 'Main Gate' },
  ];
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="flex items-end justify-center gap-10">
        <div className="flex flex-col items-center gap-3">
          <div className="relative flex size-20 items-center justify-center rounded-3xl bg-white/10 ring-1 ring-white/15">
            <span className="absolute inset-0 animate-ping-slow rounded-3xl bg-white/10" />
            <Bluetooth className="size-9 text-white" aria-hidden />
          </div>
          <span className="text-xs font-medium text-white/70">Gate beacon</span>
        </div>
        <div className="mb-8 flex gap-1.5" aria-hidden>
          {[0, 1, 2].map((i) => (
            <span key={i} className="size-1.5 animate-pulse rounded-full bg-white/60" style={{ animationDelay: `${i * 200}ms` }} />
          ))}
        </div>
        <div className="flex flex-col items-center gap-3">
          <div className="flex size-20 items-center justify-center rounded-3xl bg-white/10 ring-1 ring-white/15">
            <Smartphone className="size-9 text-white" aria-hidden />
          </div>
          <span className="text-xs font-medium text-white/70">Student's phone</span>
        </div>
      </div>
      <div className="mt-10 space-y-2.5">
        {names.map((x, i) => (
          <div key={x.n} className="flex animate-pop items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-xl shadow-black/20" style={{ animationDelay: `${300 + i * 350}ms`, animationFillMode: 'both' }}>
            <CircleCheck className="size-5 text-present" aria-hidden />
            <span className="flex-1 text-sm font-semibold text-ink">{x.n}</span>
            <span className="text-xs text-ink-2">
              {x.g} · {x.t}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Login() {
  const queryClient = useQueryClient();
  const { data: info } = useQuery({ queryKey: ['public-info'], queryFn: () => api.get<PublicInfo>('/public/info'), retry: 1 });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.send('/v1/admin/login', 'POST', { email, password });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh grid-cols-1 lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#0f1411] p-12 text-white lg:flex lg:flex-col">
        <div className="pointer-events-none absolute -top-40 -left-40 size-[520px] rounded-full bg-[radial-gradient(circle,rgba(10,172,35,0.35),transparent_65%)]" />
        <div className="pointer-events-none absolute -right-32 -bottom-48 size-[520px] rounded-full bg-[radial-gradient(circle,rgba(37,125,224,0.28),transparent_65%)]" />
        <div className="relative flex items-center gap-3">
          <Logo />
          <span className="text-lg font-semibold tracking-tight">IMS Attendance</span>
        </div>
        <div className="relative my-auto py-10">
          <h1 className="max-w-lg text-4xl leading-tight font-semibold tracking-tight">Walk through the gate. You're marked present.</h1>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-white/70">
            A small Bluetooth beacon at each gate. The student's phone hears it and checks in on its own, so staff see who is here and who
            is missing the moment it happens.
          </p>
          <div className="mt-12">
            <GateScene />
          </div>
        </div>
        <p className="relative text-xs text-white/50">Proof of concept · separate database, not connected to the CRM</p>
      </section>

      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <Logo />
            <span className="text-lg font-semibold tracking-tight">IMS Attendance</span>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Staff sign in</h2>
          <p className="mt-1.5 text-sm text-ink-2">{info?.schoolName ?? 'See today’s attendance as it happens.'}</p>

          <form onSubmit={submit} className="mt-8 space-y-4">
            <Field label="Email">
              <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@school.edu" required autoFocus />
            </Field>
            <Field label="Password">
              <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            {error && (
              <p className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-bad-text" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" className="w-full" loading={busy}>
              Sign in <ArrowRight className="size-4" aria-hidden />
            </Button>
          </form>

          {info?.demoLogin && (
            <div className="mt-6 rounded-2xl border border-dashed border-black/15 bg-white p-4 text-[13px]">
              <p className="font-medium text-ink">Demo sign-in</p>
              <p className="mt-1 text-ink-2">
                {info.demoLogin.email} · {info.demoLogin.password}
              </p>
              <button
                type="button"
                className="mt-2.5 text-[13px] font-semibold text-ink underline decoration-black/20 underline-offset-4 hover:decoration-black"
                onClick={() => {
                  setEmail(info.demoLogin!.email);
                  setPassword(info.demoLogin!.password);
                }}
              >
                Fill it in for me
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
