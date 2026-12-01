/**
 * The player's Watch together sheet: start a room, share its link or QR code, see who's in
 * and who's loading, and what it costs your upload.
 */
import { Check, Copy, LoaderCircle, LogOut, Users } from 'lucide-react';
import { useState } from 'react';
import type { PartyState } from '@opex/shared';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Controls';
import { QrCode } from '@/components/ui/QrCode';
import { Sheet } from '@/components/ui/Sheet';
import { partyLink } from '@/lib/party';

export function BandwidthNote() {
  return (
    <div className="rounded-md bg-white/5 p-3 text-xs leading-relaxed text-fg-2" data-testid="party-bandwidth">
      <p className="mb-1 font-medium text-fg-1">What it costs your upload</p>
      <p>
        Everyone streams their own copy from this server, so your upload needs about one stream per viewer: three people watching a 10 Mbps
        film use about 30 Mbps. Someone on a slow link can pick a lower quality just for themselves.
      </p>
      <p className="mt-1">A Discord screen share sends one stream, but squeezes the picture and sound to fit it.</p>
    </div>
  );
}

export function WatchTogetherSheet({
  open,
  onOpenChange,
  container,
  party,
  meId,
  onStart,
  onLeave,
  onWaitForAll,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  container: HTMLElement | null;
  party: PartyState | null;
  meId: number | null;
  onStart: () => Promise<unknown>;
  onLeave: () => void;
  onWaitForAll: (on: boolean) => void;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const link = party ? partyLink(party.code) : '';
  const isHost = !!party && party.hostId === meId;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Watch together" side="auto" overlayStyle="media" container={container} className="lg:!max-w-md" testId="party-sheet">
      {!party ? (
        <div className="flex flex-col gap-4 px-3">
          <p className="text-sm text-fg-1">
            Watch with other people on this server, each on their own screen. When anyone plays, pauses or skips, everyone does.
          </p>
          <Button
            variant="primary"
            icon={starting ? <LoaderCircle className="size-4 animate-spin" /> : <Users className="size-4" />}
            disabled={starting}
            data-testid="party-start"
            onClick={() => {
              setStarting(true);
              setError(null);
              onStart()
                .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Couldn’t start a room'))
                .finally(() => setStarting(false));
            }}
          >
            Start a room
          </Button>
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          <BandwidthNote />
        </div>
      ) : (
        <div className="flex flex-col gap-5 px-3" data-testid="party-room">
          <section className="flex items-start gap-4">
            <QrCode value={link} label="QR code for the room link" className="size-28" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-fg-2">Room code</p>
              <p className="font-mono text-2xl font-semibold tracking-widest" data-testid="party-code">
                {party.code}
              </p>
              <p className="mt-1 text-xs text-fg-2">They sign in to this server, then open the link or scan the code.</p>
              <Button
                variant="glass"
                size="sm"
                className="mt-2"
                icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                onClick={() => {
                  void navigator.clipboard.writeText(link).catch(() => undefined);
                  setCopied(true);
                }}
                data-testid="party-copy"
              >
                {copied ? 'Link copied' : 'Copy link'}
              </Button>
            </div>
          </section>
          {party.waitingFor.length ? (
            <p className="rounded-md bg-white/5 px-3 py-2 text-sm" role="status">
              Waiting for {party.waitingFor.join(', ')}…
            </p>
          ) : null}
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-2">Watching ({party.members.length})</h3>
            <ul className="flex flex-col gap-1.5" data-testid="party-members">
              {party.members.map((m) => (
                <li key={m.userId} className="flex items-center gap-2 text-sm">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-white/10 text-xs font-semibold uppercase">{m.name.slice(0, 1)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {m.name}
                    {m.userId === meId ? ' (you)' : ''}
                  </span>
                  {m.buffering ? <span className="text-xs text-warning">loading</span> : null}
                  {m.isHost ? <span className="text-xs text-fg-2">started it</span> : null}
                </li>
              ))}
            </ul>
          </section>
          <label className="flex items-center justify-between gap-3">
            <span>
              <span className="block text-sm font-medium">Wait for everyone</span>
              <span className="block text-xs text-fg-2">Pause when someone’s player is loading.{isHost ? '' : ' The person who started the room can change this.'}</span>
            </span>
            <Switch label="Wait for everyone" checked={party.waitForAll} disabled={!isHost} onCheckedChange={onWaitForAll} />
          </label>
          <BandwidthNote />
          <Button variant="glass" icon={<LogOut className="size-4" />} onClick={onLeave} data-testid="party-leave">
            Leave the room
          </Button>
        </div>
      )}
    </Sheet>
  );
}
