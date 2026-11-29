/** Renders toasts from lib/toast with Radix Toast. Lazy-loaded (keeps Radix out of the entry chunk). */
import * as T from '@radix-ui/react-toast';
import { useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useStore } from '@/lib/store';
import { dismissToast, toastStore } from '@/lib/toast';

export function Toaster() {
  const items = useStore(toastStore);
  // In the player the bottom of the screen is the seek bar and the transport buttons (Next among
  // them): a toast there sat on top of them and swallowed their clicks. Show toasts at the top instead.
  const inPlayer = useRouterState({ select: (s) => s.location.pathname.startsWith('/watch/') });
  return (
    <T.Provider swipeDirection={inPlayer ? 'up' : 'down'} duration={5000}>
      {items.map((t) => (
        <T.Root
          key={t.id}
          data-testid="toast"
          open={t.open}
          duration={t.durationMs ?? (t.action ? 7000 : 4000)}
          onOpenChange={(o) => {
            if (!o) dismissToast(t.id);
          }}
          className={cn(
            'glass pointer-events-auto flex w-full items-center gap-3 rounded-lg border border-line-2 bg-glass-strong px-4 py-3 shadow-pop',
            'data-[state=open]:animate-pop-in data-[state=closed]:animate-fade-in data-[state=closed]:opacity-0',
            'data-[swipe=move]:translate-y-[var(--radix-toast-swipe-move-y)] data-[swipe=end]:animate-fade-in',
            t.variant === 'error' && 'border-danger/60',
          )}
        >
          <div className="min-w-0 flex-1">
            <T.Title className="text-base font-semibold">{t.title}</T.Title>
            {t.description ? <T.Description className="text-sm text-fg-2">{t.description}</T.Description> : null}
          </div>
          {t.action ? (
            <T.Action altText={t.action.label} asChild>
              <button
                type="button"
                className="h-9 rounded-pill px-3 text-sm font-semibold text-accent-text hover:bg-bg-3"
                onClick={() => {
                  t.action?.onClick();
                  dismissToast(t.id);
                }}
              >
                {t.action.label}
              </button>
            </T.Action>
          ) : null}
          <T.Close aria-label="Dismiss" className="grid size-8 place-items-center rounded-pill text-fg-2 hover:bg-bg-3 hover:text-fg-0">
            <X className="size-4" />
          </T.Close>
        </T.Root>
      ))}
      <T.Viewport
        className={cn(
          'fixed inset-x-0 z-[60] mx-auto flex w-full max-w-md flex-col gap-2 px-4 outline-none',
          inPlayer
            ? 'top-[calc(var(--safe-top)+4.5rem)]'
            : 'bottom-[calc(var(--tabbar-h)+var(--safe-bottom)+0.75rem)] lg:right-6 lg:bottom-6 lg:left-auto lg:mx-0',
        )}
        style={{ zIndex: 70 }}
      />
    </T.Provider>
  );
}
