import './index.css';

import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';

import { Layout } from './components/Layout';
import { ToastProvider } from './components/toast';
import { Button, Spinner } from './components/ui';
import { api, ApiError } from './lib/api';
import { LiveProvider } from './lib/live';
import type { Me } from './lib/types';
import { Gates } from './pages/Gates';
import { Login } from './pages/Login';
import { Reports } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { StudentDetail } from './pages/StudentDetail';
import { Students } from './pages/Students';
import { Today } from './pages/Today';

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    // A 401 anywhere means the session ended: show the sign-in screen.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(['me'], null);
    },
  }),
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: (n, err) => !(err instanceof ApiError && err.status < 500 && err.status > 0) && n < 2 },
  },
});

/** The dashboard is served by a server on this computer or the local network (not a hosted site). */
function isLocalSite(): boolean {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
}

function App() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<Me>('/v1/admin/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: Infinity,
    retry: false,
  });

  if (me.isPending) return <Spinner label="Opening…" />;
  if (me.isError)
    return (
      <div className="mx-auto mt-24 max-w-md px-6 text-center text-sm text-ink-2">
        <p className="text-base font-semibold text-ink">Cannot reach the attendance server</p>
        {isLocalSite() ? (
          <p className="mt-2">Start it with <code className="rounded bg-black/5 px-1.5 py-0.5">npm run dev</code> in the server folder, then reload this page.</p>
        ) : (
          <p className="mt-2">The server did not answer. A free server sleeps when nobody uses it and takes about a minute to wake up: wait a moment, then try again.</p>
        )}
        <Button className="mt-4" loading={me.isFetching} onClick={() => void me.refetch()}>Try again</Button>
      </div>
    );
  if (!me.data) return <Login />;

  return (
    <LiveProvider>
      <Layout me={me.data}>
        <Routes>
          <Route path="/" element={<Today me={me.data} />} />
          <Route path="/students" element={<Students />} />
          <Route path="/students/:id" element={<StudentDetail />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/gates" element={<Gates me={me.data} />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Today me={me.data} />} />
        </Routes>
      </Layout>
    </LiveProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
