/**
 * Subtitle appearance controls, shared by Settings and the player's subtitle panel.
 * Every change is saved to the user's prefs (applies on all devices).
 */
import type { UserPrefs } from '@opex/shared';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import * as Slider from '@radix-ui/react-slider';
import { useEffect, useRef, useState } from 'react';
import { CUE_COLORS, CUE_FONTS, cueLift, cueScale } from '@/lib/subtitles';
import { Segmented, Switch } from '@/components/ui/Controls';

type Style = UserPrefs['subtitleStyle'];

const BACKGROUNDS: { value: string; label: string }[] = [
  { value: '0', label: 'Off' },
  { value: '0.25', label: '25%' },
  { value: '0.5', label: '50%' },
  { value: '0.75', label: '75%' },
  { value: '1', label: 'Solid' },
];

function Row({ label, children, dark, className }: { label: string; children: React.ReactNode; dark?: boolean; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4', className)}>
      <p className={cn('text-sm font-medium', dark ? 'text-white/85' : 'text-fg-1')}>{label}</p>
      {/* overflow-x also clips vertically: the padding leaves room for the selected swatch's
          enlarged ring. */}
      <div className="no-scrollbar -mx-1.5 -my-1.5 overflow-x-auto px-1.5 py-1.5">{children}</div>
    </div>
  );
}

/** Settings: two controls to a row once the card is wide enough (its own width, not the window's:
 * the settings sidebar takes some), with lines between, like the rest of the page's cards. */
function Pairs({ cells }: { cells: React.ReactNode[] }) {
  const rows: React.ReactNode[][] = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(cells.slice(i, i + 2));
  return (
    <div className="@container divide-y divide-line-1" data-testid="subtitle-style-pairs">
      {rows.map((pair, i) => (
        <div key={i} className="-mx-4 grid grid-cols-1 divide-y divide-line-1 @2xl:grid-cols-2 @2xl:divide-x @2xl:divide-y-0">
          {pair.map((c, j) => (
            <div
              key={j}
              className="min-w-0 px-4 [&>div]:py-3.5 [&>div]:sm:flex-col [&>div]:sm:items-start [&>div]:@5xl:flex-row [&>div]:@5xl:items-center [&>div>p:first-child]:text-base [&>div>p:first-child]:text-fg-0"
            >
              {c}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function SubtitleStyleControls({
  style,
  onChange,
  onPreview,
  onPeek,
  onAdjust,
  dark,
  divided,
}: {
  style: Style;
  onChange: (patch: Partial<Style>) => void;
  /** Live, unsaved change while a slider is dragged (null when it ends). */
  onPreview?: (patch: Partial<Style> | null) => void;
  /** Show the video through the panel while a size/height change is being made. */
  onPeek?: (on: boolean) => void;
  /** Phones and narrow windows (the player's bottom sheet): size and height move to a small
   *  panel over the video (opened by this), so the subtitles can be seen moving. */
  onAdjust?: () => void;
  dark?: boolean;
  /** Settings: two controls to a row with lines between, like the rest of the page. */
  divided?: boolean;
}) {
  const fine = onAdjust ? 'hidden lg:flex' : undefined;
  const nearestBg = BACKGROUNDS.reduce((a, b) => (Math.abs(Number(b.value) - style.background) < Math.abs(Number(a.value) - style.background) ? b : a)).value;
  const cells = [
      <Row key="size" label="Size" dark={dark} className={fine}>
        <FineControl label="Subtitle size" unit="%" min={50} max={300} step={5} value={Math.round(cueScale(style) * 100)}
          onChange={(v) => onChange({ scale: v / 100 })}
          onDraft={onPreview ? (v) => onPreview(v == null ? null : { scale: v / 100 }) : undefined}
          onPeek={onPeek}
          dark={dark}
        />
      </Row>,
      <Row key="font" label="Font" dark={dark}>
        <Segmented label="Subtitle font" value={style.font} onChange={(v) => onChange({ font: v })} options={(Object.keys(CUE_FONTS) as Style['font'][]).map((k) => ({ value: k, label: CUE_FONTS[k].label }))} />
      </Row>,
      <Row key="colour" label="Colour" dark={dark}>
        <div role="radiogroup" aria-label="Subtitle colour" className="flex gap-2">
          {(Object.keys(CUE_COLORS) as Style['color'][]).map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={style.color === c}
              aria-label={c}
              onClick={() => onChange({ color: c })}
              className={cn('size-9 rounded-pill border-2 transition-transform', style.color === c ? 'scale-110 border-accent' : 'border-white/20 hover:scale-105')}
              style={{ background: CUE_COLORS[c] }}
            />
          ))}
        </div>
      </Row>,
      <Row key="background" label="Background" dark={dark}>
        <Segmented label="Subtitle background" value={nearestBg} onChange={(v) => onChange({ background: Number(v) })} options={BACKGROUNDS} />
      </Row>,
      <Row key="edge" label="Edge" dark={dark}>
        <Segmented
          label="Subtitle edge"
          value={style.edge}
          onChange={(v) => onChange({ edge: v })}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'none', label: 'None' },
            { value: 'shadow', label: 'Shadow' },
            { value: 'outline', label: 'Outline' },
            { value: 'raised', label: 'Raised' },
          ]}
        />
      </Row>,
      <Row key="position" label="Position" dark={dark}>
        <Segmented
          label="Subtitle position"
          value={style.position === 'top' ? 'top' : 'bottom'}
          onChange={(v) => onChange(v === 'top' ? { position: 'top' } : { position: 'bottom', lift: cueLift(style) })}
          options={[
            { value: 'bottom', label: 'Bottom' },
            { value: 'top', label: 'Top' },
          ]}
        />
      </Row>,
      style.position !== 'top' ? (
        <Row key="height" label="Height above bottom" dark={dark} className={fine}>
          <FineControl label="Subtitle height" unit="%" min={0} max={40} step={1} value={cueLift(style)}
            onChange={(v) => onChange({ position: 'bottom', lift: v })}
            onDraft={onPreview ? (v) => onPreview(v == null ? null : { position: 'bottom', lift: v }) : undefined}
            onPeek={onPeek}
            dark={dark}
          />
        </Row>
      ) : null,
      <Row key="bold" label="Bold" dark={dark}>
        <Switch label="Bold subtitles" checked={style.bold} onCheckedChange={(v) => onChange({ bold: v })} />
      </Row>
  ].filter(Boolean);
  if (divided) return <Pairs cells={cells} />;
  return (
    <div className="flex flex-col">
      {onAdjust ? (
        <div className="flex items-center justify-between gap-4 py-2.5 lg:hidden">
          <p className={cn('text-sm font-medium', dark ? 'text-white/85' : 'text-fg-1')}>Size & height</p>
          <Button onClick={onAdjust} data-testid="subtitle-adjust-open" variant={dark ? 'glass' : 'secondary'} size="sm">
            Adjust size & height
          </Button>
        </div>
      ) : null}
      {cells}
    </div>
  );
}

/**
 * The phone panel for subtitle size and height: small, in the middle of the screen, over the
 * playing video, so the subtitles can be watched moving while the sliders are dragged.
 */
export function SubtitleAdjustPanel({
  style,
  onChange,
  onPreview,
  onDone,
}: {
  style: Style;
  onChange: (patch: Partial<Style>) => void;
  onPreview?: (patch: Partial<Style> | null) => void;
  onDone: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onDone();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onDone]);
  return (
    <div
      role="dialog"
      aria-label="Subtitle size and height"
      data-testid="subtitle-adjust"
      className="glass pointer-events-auto absolute top-1/2 left-1/2 z-50 w-[min(22rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-white/15 bg-black/65 p-4 text-white shadow-pop"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <p className="mb-1 text-sm font-medium text-white/85">Size</p>
      <FineControl label="Subtitle size" unit="%" min={50} max={300} step={5} value={Math.round(cueScale(style) * 100)}
        onChange={(v) => onChange({ scale: v / 100 })}
        onDraft={onPreview ? (v) => onPreview(v == null ? null : { scale: v / 100 }) : undefined}
        dark
      />
      {style.position !== 'top' ? (
        <>
          <p className="mt-3 mb-1 text-sm font-medium text-white/85">Height above bottom</p>
          <FineControl label="Subtitle height" unit="%" min={0} max={40} step={1} value={cueLift(style)}
            onChange={(v) => onChange({ position: 'bottom', lift: v })}
            onDraft={onPreview ? (v) => onPreview(v == null ? null : { position: 'bottom', lift: v }) : undefined}
            dark
          />
        </>
      ) : null}
      <Button onClick={onDone} data-testid="subtitle-adjust-done" variant="primary" className="mt-4 w-full">
        Done
      </Button>
    </div>
  );
}

/** − / slider / + / number: fine-grained numeric setting (saved on release, not mid-drag). */
export function FineControl({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  onDraft,
  onPeek,
  dark,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
  /** Live value while dragging (for a preview); null when the drag ends. */
  onDraft?: (v: number | null) => void;
  /** True while the result should be visible behind the controls (drag, or just after a step). */
  onPeek?: (on: boolean) => void;
  dark?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  // The saved value. While a slider is dragged with a live preview, `value` follows the
  // preview, so comparing against it on release would skip the save and snap back.
  const dragging = useRef(false);
  const saved = useRef(value);
  useEffect(() => {
    if (!dragging.current) saved.current = value;
  }, [value]);
  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const peekFor = (ms: number) => {
    if (!onPeek) return;
    clearTimeout(peekTimer.current);
    onPeek(true);
    peekTimer.current = setTimeout(() => onPeek(false), ms);
  };
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const commit = (v: number) => {
    const c = clamp(v);
    const base = saved.current;
    dragging.current = false;
    saved.current = c;
    setDraft(c);
    if (c !== base) onChange(c);
    onDraft?.(null);
  };
  const btn = cn('grid size-9 shrink-0 place-items-center rounded-pill border text-lg leading-none disabled:opacity-40', dark ? 'border-white/15 hover:bg-white/10' : 'border-line-2 hover:bg-bg-3');
  return (
    <div className="flex items-center gap-2" role="group" aria-label={label} data-peek-keep>
      <button
        type="button"
        className={btn}
        aria-label={`${label}: less`}
        disabled={draft <= min}
        onClick={() => {
          commit(draft - step);
          peekFor(1500);
        }}
      >
        −
      </button>
      <Slider.Root
        className="relative flex h-6 w-32 touch-none items-center select-none sm:w-40"
        value={[draft]}
        min={min}
        max={max}
        step={step}
        onPointerDown={() => {
          clearTimeout(peekTimer.current);
          onPeek?.(true);
        }}
        onValueChange={([v]) => {
          const d = v ?? draft;
          dragging.current = true;
          setDraft(d);
          onDraft?.(d);
        }}
        onValueCommit={([v]) => {
          commit(v ?? draft);
          peekFor(900);
        }}
        aria-label={label}
      >
        <Slider.Track className={cn('relative h-1.5 grow rounded-pill', dark ? 'bg-white/20' : 'bg-bg-4')}>
          <Slider.Range className="absolute h-full rounded-pill bg-accent" />
        </Slider.Track>
        <Slider.Thumb className="block size-5 rounded-pill bg-white shadow-pop" aria-label={label} />
      </Slider.Root>
      <button
        type="button"
        className={btn}
        aria-label={`${label}: more`}
        disabled={draft >= max}
        onClick={() => {
          commit(draft + step);
          peekFor(1500);
        }}
      >
        +
      </button>
      <label className="flex items-center gap-1">
        <span className="sr-only">{label} value</span>
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(e) => setDraft(Number(e.target.value))}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit(draft);
              peekFor(1500);
            }
          }}
          className={cn('tabular h-9 w-16 rounded-md border px-2 text-right text-sm', dark ? 'border-white/15 bg-black/30 text-white' : 'field')}
        />
        {unit ? <span className="text-sm text-fg-2">{unit}</span> : null}
      </label>
    </div>
  );
}
