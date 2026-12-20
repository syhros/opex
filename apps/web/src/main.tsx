import { QueryClient, QueryClientProvider, hashKey } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isApiError, setUnauthorizedHandler } from '@/lib/api';
import { currentScope } from '@/lib/serverScope';
import { qk } from '@/lib/queryKeys';
import { createAppRouter } from '@/router';
// Early, so Android's one-off install prompt event is caught before the app has rendered.
import '@/lib/install';
import { meQuery, setupStatusQuery } from '@/queries/auth';
import type { HomeResponse } from '@opex/shared';
import '@/styles/app.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A friend's server (/s/<id>/…) has its own cache: its item 5 isn't this server's item 5.
      queryKeyHashFn: (key) => hashKey([currentScope(), ...key]),
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => {
        if (isApiError(err) && err.status >= 400 && err.status < 500) return false;
        // This server already waited for the friend's (up to 20 s); asking again only keeps the skeleton up.
        if (isApiError(err) && (err.code === 'friend_timeout' || err.code === 'friend_unreachable')) return false;
        return count < 2;
      },
    },
    mutations: { retry: 0 },
  },
});

const router = createAppRouter(queryClient);

// index.html preloads these two; fetch them now on every route so the preloads are always
// consumed at boot (an unconsumed 401 preload could otherwise answer a request after sign-in).
void queryClient.prefetchQuery(setupStatusQuery);
void queryClient.prefetchQuery(meQuery);

// The server inlines Home for a signed-in load of "/" (see homeShell in the server's app.ts).
const boot = window as typeof window & { __OPEX_HOME__?: HomeResponse };
if (boot.__OPEX_HOME__) {
  queryClient.setQueryData(qk.home, boot.__OPEX_HOME__);
  delete boot.__OPEX_HOME__;
}

// Any 401 from a data call (session expired) → back to sign-in, keeping the current location.
setUnauthorizedHandler(() => {
  queryClient.removeQueries({ queryKey: qk.me });
  const here = window.location.pathname + window.location.search;
  if (!here.startsWith('/login') && !here.startsWith('/setup')) {
    void router.navigate({ to: '/login', search: { redirect: here === '/' ? undefined : here } });
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);

// Register the service worker after first load (keeps workbox-window out of the critical path).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void import('@/lib/sw').then((m) => m.registerServiceWorker());
  });
}
