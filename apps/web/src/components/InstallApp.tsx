/**
 * "Add to Home Screen": a card at the top of Settings and a banner on first launch, both on
 * phones and tablets only, until opex is opened from the Home Screen. On Android the button
 * opens the browser's install prompt; on iPhone and iPad (which never let a page add itself)
 * it shows the three Share-sheet steps.
 */
import { useEffect, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { EllipsisVertical, Plus, Share, SquarePlus, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { bannerDismissed, dismissBanner, promptInstall, useInstall, type InstallPlatform } from '@/lib/install';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Sheet';
import { Logo } from '@/components/shell/Logo';

const PITCH = 'Opens full screen like an app, without the browser’s bars, straight from your Home Screen.';

function useAddToHomeScreen() {
  const install = useInstall();
  const [stepsOpen, setStepsOpen] = useState(false);
  const start = async () => {
    if (install.canPrompt) {
      await promptInstall();
      return;
    }
    setStepsOpen(true);
  };
  const steps = <InstallSteps open={stepsOpen} onOpenChange={setStepsOpen} platform={install.platform} />;
  return { offer: install.offer, start, steps };
}

/** The Settings card (phones and tablets, until installed). */
export function InstallCard({ className }: { className?: string }) {
  const { offer, start, steps } = useAddToHomeScreen();
  if (!offer) return null;
  return (
    <section
      aria-label="Add to Home Screen"
      data-testid="install-card"
      className={cn('flex items-center gap-3 rounded-lg border border-line-2 bg-bg-1 p-4', className)}
    >
      <Logo wordmark={false} className="shrink-0 [&_svg]:size-10" />
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-semibold">Add opex to your Home Screen</h2>
        <p className="text-sm text-fg-2">{PITCH}</p>
      </div>
      <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => void start()} className="shrink-0">
        Add
      </Button>
      {steps}
    </section>
  );
}

/** First launch on a phone: a banner above the tab bar until it's dismissed or opex is installed. */
export function InstallBanner() {
  const { offer, start, steps } = useAddToHomeScreen();
  const [dismissed, setDismissed] = useState(bannerDismissed);
  const [ready, setReady] = useState(false);
  // Settings has its own card; the player covers the screen.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const elsewhere = path.startsWith('/settings') || path.includes('/watch/');

  // Let the first screen settle before it slides up.
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 1500);
    return () => window.clearTimeout(t);
  }, []);

  const close = () => {
    dismissBanner();
    setDismissed(true);
  };

  return (
    <>
      {offer && ready && !dismissed && !elsewhere ? (
        <div
          role="region"
          aria-label="Add to Home Screen"
          data-testid="install-banner"
          className="fixed inset-x-3 bottom-[calc(var(--tabbar-h)+max(0.5rem,var(--safe-bottom))+0.75rem)] z-40 mx-auto max-w-lg animate-sheet-up lg:hidden"
        >
          <div className="glass flex items-center gap-3 rounded-xl border border-line-2 bg-glass-strong py-3 pr-2 pl-3 shadow-pop">
            <Logo wordmark={false} className="shrink-0 [&_svg]:size-9" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">Add to Home Screen</p>
              <p className="text-xs text-fg-2">Use opex like an app, full screen.</p>
            </div>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                close();
                void start();
              }}
            >
              Add
            </Button>
            <IconButton label="Not now" size="sm" onClick={close}>
              <X className="size-4" />
            </IconButton>
          </div>
        </div>
      ) : null}
      {steps}
    </>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-semibold text-accent-text">{n}</span>
      <span className="pt-0.5">{children}</span>
    </li>
  );
}

const icon = 'mx-0.5 inline size-[1.1em] -translate-y-px align-middle text-accent-text';

function InstallSteps({
  open,
  onOpenChange,
  platform,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  platform: InstallPlatform;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add opex to your Home Screen"
      description={PITCH}
      testId="install-steps"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)} className="w-full">
          Got it
        </Button>
      }
    >
      {platform === 'ios' ? (
        <>
          <ol className="flex flex-col gap-3 text-base">
            <Step n={1}>
              Tap <Share className={icon} aria-label="Share" /> <b>Share</b> in Safari’s toolbar. If you can’t see it, tap{' '}
              <b>⋯</b> first.
            </Step>
            <Step n={2}>
              Scroll down and tap <SquarePlus className={icon} aria-hidden /> <b>Add to Home Screen</b>.
            </Step>
            <Step n={3}>
              Tap <b>Add</b>, then open opex from your Home Screen.
            </Step>
          </ol>
          <p className="mt-4 text-sm text-fg-2">
            No Add to Home Screen? Open this page in Safari: apps that show web pages inside themselves can’t add them.
          </p>
        </>
      ) : (
        <ol className="flex flex-col gap-3 text-base">
          <Step n={1}>
            Tap <EllipsisVertical className={icon} aria-label="the menu" /> in your browser’s toolbar.
          </Step>
          <Step n={2}>
            Tap <b>Install app</b> or <b>Add to Home screen</b>.
          </Step>
          <Step n={3}>Confirm, then open opex from your Home Screen.</Step>
        </ol>
      )}
    </Dialog>
  );
}
