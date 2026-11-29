/** Player → "Stream window" options: open/close it, its shape, size, picture, subtitles and sound. */
import { AlertTriangle, ExternalLink, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Segmented, Select, Switch } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';
import type { PictureMode } from '@/lib/picture';
import {
  canPickSoundOutput,
  closeStreamWindow,
  hdrWhiteNits,
  listSoundOutputs,
  openStreamWindow,
  storeStreamSettings,
  HDR_PRESETS,
  STREAM_SHAPES,
  STREAM_SIZES,
  type StreamSettings,
  type StreamShape,
} from '@/lib/streamWindow';

const PICTURES: { value: PictureMode; label: string }[] = [
  { value: 'fit', label: 'Fit' },
  { value: 'crop', label: 'Crop bars' },
  { value: 'fill', label: 'Fill' },
];

/** "40% · white at 200 nits" style readout for the HDR slider. */
function hdrLabel(level: number): string {
  if (level <= 0) return 'Off: Chrome’s own (dark) picture';
  return `Level ${level} · white at about ${Math.round(hdrWhiteNits(level))} nits`;
}

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="text-sm font-medium text-fg-0">{title}</p>
        {hint ? <p className="text-xs text-fg-2">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function StreamPanel({
  open,
  onOpenChange,
  settings,
  windowState,
  hdr,
  container,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settings: StreamSettings;
  windowState: { open: boolean; hidden: boolean };
  /** What's playing now is HDR. */
  hdr: boolean;
  container: HTMLElement | null;
}) {
  const [outputs, setOutputs] = useState<{ id: string; label: string }[]>([]);
  const [blocked, setBlocked] = useState(false);
  const soundOk = canPickSoundOutput();
  useEffect(() => {
    if (open && soundOk) void listSoundOutputs().then(setOutputs).catch(() => undefined);
  }, [open, soundOk]);
  const named = outputs.some((o) => o.label);
  const set = (patch: Partial<StreamSettings>) => storeStreamSettings(patch);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Stream window" description="A clean copy of the player for sharing in Discord: no controls, just the picture. You control it from here." overlayStyle="media" container={container} testId="stream-panel">
      <div className="flex flex-col gap-5 p-5">
        <div className="flex flex-wrap items-center gap-2">
          {windowState.open ? (
            <>
              <Button variant="primary" icon={<ExternalLink className="size-4" />} onClick={() => openStreamWindow(settings)}>
                Bring to front
              </Button>
              <Button variant="ghost" icon={<X className="size-4" />} onClick={closeStreamWindow}>
                Close it
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              data-testid="stream-open"
              icon={<ExternalLink className="size-4" />}
              onClick={() => {
                setBlocked(!openStreamWindow(settings));
              }}
            >
              Open stream window
            </Button>
          )}
        </div>
        {blocked && !windowState.open ? <p className="text-sm text-danger">The browser blocked the window. Allow pop-ups for opex and try again.</p> : null}
        {windowState.open && windowState.hidden ? (
          <p className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-fg-1">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            The stream window is minimised or covered. The browser stops drawing hidden windows, so your stream freezes. Keep part of it on screen, or put it on another monitor.
          </p>
        ) : null}

        <Row title="Shape" hint="The window keeps this shape, whatever your monitor’s shape. Film follows the video.">
          <Segmented label="Shape" value={settings.shape} options={STREAM_SHAPES} onChange={(v) => set({ shape: v as StreamShape })} />
        </Row>
        <Row title="Size" hint="Height in real pixels. It shrinks if your screen is too small.">
          <Segmented label="Size" value={String(settings.size)} options={STREAM_SIZES.map((s) => ({ value: String(s.value), label: s.label }))} onChange={(v) => set({ size: Number(v) as StreamSettings['size'] })} />
        </Row>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-fg-0">Keep the shape when resized</p>
            <p className="text-xs text-fg-2">Drag the window to any width; the height follows.</p>
          </div>
          <Switch label="Keep the shape when resized" checked={settings.lockShape} onCheckedChange={(v) => set({ lockShape: v })} />
        </div>
        <Row title="Picture" hint="Crop bars zooms past black bars baked into the video.">
          <Segmented label="Picture" value={settings.picture} options={PICTURES} onChange={(v) => set({ picture: v })} />
        </Row>
        <Row
          title="HDR brightness"
          hint={`Chrome turns HDR films dark when the stream window copies them; this brings the brightness back. Standard matches a normal SDR copy; Match OBS copies an OBS capture of the player. ${hdr ? 'This film is playing in HDR.' : 'This film isn’t playing in HDR, so nothing changes.'}`}
        >
          <div className="flex flex-col gap-1.5">
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.hdrLevel}
              onChange={(e) => set({ hdrLevel: Number(e.target.value) })}
              aria-label="HDR brightness"
              aria-valuetext={hdrLabel(settings.hdrLevel)}
              data-testid="stream-hdr-level"
              className="w-full accent-[var(--accent)]"
            />
            <div className="relative h-4 text-[11px] text-fg-2" aria-hidden>
              {(
                [
                  ['Off', HDR_PRESETS.off],
                  ['Standard', HDR_PRESETS.standard],
                  ['Bright', HDR_PRESETS.bright],
                ] as const
              ).map(([label, at]) => (
                <button
                  key={label}
                  type="button"
                  tabIndex={-1}
                  className="absolute -translate-x-1/2 hover:text-fg-0 first:translate-x-0 last:-translate-x-full"
                  style={{ left: `${at}%` }}
                  onClick={() => set({ hdrLevel: at })}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-xs text-fg-1">{hdrLabel(settings.hdrLevel)}</p>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-fg-0">Lift dark shadows</p>
              <p className="text-xs text-fg-2">Greys out the deepest blacks a little, as OBS does, so dark scenes show more.</p>
            </div>
            <Switch label="Lift dark shadows" checked={settings.hdrLift} onCheckedChange={(v) => set({ hdrLift: v })} />
          </div>
          <button type="button" className="self-start text-sm font-semibold text-accent-text" onClick={() => set({ hdrLevel: HDR_PRESETS.obs, hdrLift: true })}>
            Match OBS
          </button>
        </Row>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-fg-0">Subtitles</p>
            <p className="text-xs text-fg-2">Shows the subtitles playing here, in the same style.</p>
          </div>
          <Switch label="Subtitles in the stream window" checked={settings.subtitles} onCheckedChange={(v) => set({ subtitles: v })} />
        </div>
        {soundOk ? (
          <Row title="Extra copy of the sound" hint="Leave this off for Discord: sharing the window with sound already sends opex’s sound, and an extra copy would play twice. Pick a device only if you route sound yourself, e.g. to a virtual cable.">
            <Select value={settings.sound} onChange={(e) => set({ sound: e.target.value })} aria-label="Extra copy of the sound">
              <option value="off">Off</option>
              <option value="default">System default output</option>
              {outputs.map((o, i) => (
                <option key={o.id} value={o.id}>
                  {o.label || `Output ${i + 1}`}
                </option>
              ))}
              {settings.sound !== 'off' && settings.sound !== 'default' && !outputs.some((o) => o.id === settings.sound) ? <option value={settings.sound}>Chosen device</option> : null}
            </Select>
            {!named ? (
              <button type="button" className="self-start text-sm font-semibold text-accent-text" onClick={() => void listSoundOutputs(true).then(setOutputs)}>
                Show device names (the browser asks for microphone access to list them)
              </button>
            ) : null}
          </Row>
        ) : null}

        <div className="flex flex-col gap-1.5 rounded-md bg-bg-2 p-3 text-xs text-fg-2">
          <p>
            In Discord, share the window called <span className="font-semibold text-fg-1">opex stream</span>, with sound on.
          </p>
          <p>Install opex as an app (browser menu → Install) and the stream window opens without the address bar.</p>
          <p>Double-click the stream window to make it full screen.</p>
        </div>
      </div>
    </Sheet>
  );
}
