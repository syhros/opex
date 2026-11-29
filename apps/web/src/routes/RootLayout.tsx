import { Link, Outlet, useRouter } from '@tanstack/react-router';
import { Compass } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from '@/lib/store';
import { toastStore } from '@/lib/toast';
import { ErrorState, EmptyState } from '@/components/ui/States';
import { Logo } from '@/components/shell/Logo';

const Toaster = lazy(() => import('@/components/ui/Toast').then((m) => ({ default: m.Toaster })));

export function RootLayout() {
  // Load the Radix toaster after first paint, or as soon as a toast is queued.
  const pending = useStore(toastStore).length > 0;
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (ric) ric(() => setIdle(true));
    else setTimeout(() => setIdle(true), 1500);
  }, []);
  return (
    <>
      <Outlet />
      {idle || pending ? (
        <Suspense fallback={null}>
          <Toaster />
        </Suspense>
      ) : null}
    </>
  );
}

export function RouteError({ error, reset }: { error: unknown; reset?: () => void }) {
  const router = useRouter();
  return (
    <div className="page-x flex min-h-dvh flex-col items-center justify-center gap-6 pt-safe">
      <Logo />
      <h1 className="sr-only">Something went wrong</h1>
      <ErrorState
        error={error}
        title="opex couldn’t load this page"
        onRetry={() => {
          reset?.();
          void router.invalidate();
        }}
        className="w-full"
      />
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page-x pt-safe">
      <EmptyState
        icon={<Compass />}
        title="Nothing here"
        action={
          <Link to="/" className="font-semibold text-accent-text">
            Go home
          </Link>
        }
      >
        <h1 className="sr-only">Page not found</h1>
        That page doesn’t exist, or it moved.
      </EmptyState>
    </div>
  );
}

/** Thin top progress bar while a lazy route loads. */
export function PendingBar() {
  return (
    <div className="fixed inset-x-0 top-0 z-[80] h-0.5 overflow-hidden" role="progressbar" aria-label="Loading">
      <div className="h-full w-1/3 animate-[shimmer_1.2s_linear_infinite] bg-accent" style={{ animationName: 'pending-slide' }} />
      <style>{'@keyframes pending-slide{from{transform:translateX(-100%)}to{transform:translateX(300%)}}'}</style>
    </div>
  );
}
