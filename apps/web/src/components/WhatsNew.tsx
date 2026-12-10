/**
 * "What's new": after opex updates, a small card at the bottom right says so, with a What's new
 * button that shows the release notes since the version you last saw. Everyone sees it once per
 * update, on each device. The notes come from CHANGELOG.md, bundled and loaded only when opened.
 */
import { useRouterState } from '@tanstack/react-router';
import { ExternalLink, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { compareVersions } from '@opex/shared';
import { entriesBetween, noteBlocks, parseChangelog, type ChangelogEntry } from '@/lib/changelog';
import { useAutoDismiss } from '@/lib/autoDismiss';
import { useServerVersion } from '@/lib/version';
import { Button, IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Sheet';
import { Skeleton } from '@/components/ui/States';
import { safeHref } from '../lib/safeHref';

const SEEN_KEY = 'opex.seen-version';
/** The card closes itself after this long on screen (counted as seen, like closing it). */
export const WHATS_NEW_SHOWN_MS = 2 * 60_000;

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}
function writeSeen(v: string) {
  try {
    localStorage.setItem(SEEN_KEY, v);
  } catch {
    /* private mode: shows again next time */
  }
}

export function WhatsNew() {
  const version = useServerVersion();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [from, setFrom] = useState<string | null>(null);
  const [card, setCard] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!version) return;
    const seen = readSeen();
    // First visit on this device: nothing to compare with, so nothing to announce.
    if (!seen) return writeSeen(version);
    if (compareVersions(version, seen) > 0) {
      setFrom(seen);
      setCard(true);
    }
  }, [version]);

  const done = () => {
    if (version) writeSeen(version);
    setCard(false);
  };
  const shown = card && !!version && !path.includes('/watch/');
  const hold = useAutoDismiss(shown, WHATS_NEW_SHOWN_MS, done);

  return (
    <>
      {shown ? (
        <div
          {...hold}
          role="region"
          aria-label="opex was updated"
          data-testid="whats-new"
          className="fixed inset-x-3 bottom-[calc(var(--tabbar-h)+max(0.5rem,var(--safe-bottom))+0.75rem)] z-40 mx-auto max-w-sm animate-sheet-up lg:right-6 lg:bottom-6 lg:left-auto lg:mx-0"
        >
          <div className="glass flex items-center gap-3 rounded-xl border border-line-2 bg-glass-strong py-3 pr-2 pl-4 shadow-pop">
            <Sparkles className="size-5 shrink-0 text-accent-text" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">opex {version} is here</p>
              <p className="text-xs text-fg-2">Updated since you were last here.</p>
            </div>
            <Button
              size="sm"
              variant="primary"
              data-testid="whats-new-open"
              onClick={() => {
                setOpen(true);
                done();
              }}
            >
              What’s new
            </Button>
            <IconButton label="Dismiss" size="sm" onClick={done}>
              <X className="size-4" />
            </IconButton>
          </div>
        </div>
      ) : null}
      {version ? <WhatsNewDialog open={open} onOpenChange={setOpen} from={from} to={version} /> : null}
    </>
  );
}

export function WhatsNewDialog({ open, onOpenChange, from, to }: { open: boolean; onOpenChange: (o: boolean) => void; from: string | null; to: string }) {
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null);
  useEffect(() => {
    if (!open || entries) return;
    void import('../../../../CHANGELOG.md?raw')
      .then((m: { default: string }) => setEntries(parseChangelog(m.default)))
      .catch(() => setEntries([]));
  }, [open, entries]);
  const shown = entries ? (from ? entriesBetween(entries, from, to, compareVersions) : entries.filter((e) => e.version === to)) : null;
  const releaseUrl = `https://github.com/syhros/opex/releases/tag/v${to}`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="What’s new"
      description={from ? `Since opex ${from}` : `In opex ${to}`}
      testId="whats-new-dialog"
      footer={
        <div className="flex items-center justify-between gap-2">
          <a href={safeHref(releaseUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-fg-2 hover:text-fg-0 hover:underline">
            Release page <ExternalLink className="size-3.5" />
          </a>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      }
    >
      <div className="max-h-[60dvh] overflow-y-auto pr-1">
        {!shown ? (
          <Skeleton className="h-40" />
        ) : shown.length === 0 ? (
          <p className="text-sm text-fg-2">The notes for this version are on the release page.</p>
        ) : (
          shown.map((e) => (
            <section key={e.version} className="mb-5 last:mb-0">
              {shown.length > 1 ? <h3 className="mb-2 text-sm font-semibold text-fg-0">opex {e.version}</h3> : null}
              <Notes body={e.body} />
            </section>
          ))
        )}
      </div>
    </Dialog>
  );
}

function Notes({ body }: { body: string }) {
  const blocks = noteBlocks(body);
  const out: React.ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (!items.length) return;
    out.push(
      <ul key={`ul${out.length}`} className="mb-3 list-disc space-y-1.5 pl-5 text-sm text-fg-1 marker:text-fg-3">
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>,
    );
    items = [];
  };
  for (const b of blocks) {
    if (b.kind === 'item') {
      items.push(b.text);
      continue;
    }
    flush();
    out.push(
      b.kind === 'heading' ? (
        <h4 key={out.length} className="mt-3 mb-1.5 text-xs font-semibold tracking-wider text-fg-2 uppercase first:mt-0">
          {b.text}
        </h4>
      ) : (
        <p key={out.length} className="mb-3 text-sm text-fg-1">
          {b.text}
        </p>
      ),
    );
  }
  flush();
  return <>{out}</>;
}
