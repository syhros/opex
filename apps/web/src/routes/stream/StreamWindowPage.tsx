/**
 * /stream — the stream window (opened from the player). Draws the opener's video and the
 * subtitles on screen onto a canvas of a fixed shape; no controls. See lib/streamWindow.ts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Logo } from '@/components/shell/Logo';
import { Spinner } from '@/components/ui/Button';
import { cueLift, cuePreviewStyle, cueScale } from '@/lib/subtitles';
import { fitRect, frameIsHdr, hdrActive, hdrTable, pictureRects, shapeAspect, useStreamSettings, windowTarget, type StreamFeed } from '@/lib/streamWindow';

type Status = 'live' | 'idle' | 'closed';

function openerWindow(): Window | null {
  try {
    const o = window.opener as Window | null;
    return o && !o.closed ? o : null;
  } catch {
    return null;
  }
}

function currentFeed(): StreamFeed | null {
  try {
    const f = openerWindow()?.opexStreamFeed ?? null;
    return f && f.video.isConnected ? f : null;
  } catch {
    return null;
  }
}

/** Cues the player is showing right now (plain-text subtitles; styled ones are a canvas). */
function showingCues(video: HTMLVideoElement): VTTCue[] {
  const out: VTTCue[] = [];
  for (const t of Array.from(video.textTracks)) {
    if (t.mode !== 'showing' || !t.activeCues) continue;
    for (const c of Array.from(t.activeCues)) out.push(c as VTTCue);
  }
  return out;
}

const isMaximised = () => window.outerWidth >= screen.availWidth - 2 && window.outerHeight >= screen.availHeight - 2;

export function StreamWindowPage() {
  const settings = useStreamSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cuesRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>(() => (openerWindow() ? 'idle' : 'closed'));
  const [buffering, setBuffering] = useState(false);
  // The stream's current shape (follows the film for "Film").
  const aspectRef = useRef(16 / 9);
  const [aspect, setAspect] = useState(16 / 9);

  // Page chrome: black, no cursor, a title Discord's window list can show.
  useEffect(() => {
    document.title = 'opex stream';
    const root = document.documentElement;
    const prev = { bg: root.style.background, overflow: root.style.overflow };
    root.style.background = '#000';
    root.style.overflow = 'hidden';
    return () => {
      root.style.background = prev.bg;
      root.style.overflow = prev.overflow;
    };
  }, []);

  // Tell the main window we're here (again after it reloads).
  useEffect(() => {
    const register = () => {
      const o = openerWindow();
      try {
        if (o && o.opexStreamWindow !== window) o.opexStreamWindow = window;
      } catch {
        /* ignore */
      }
    };
    register();
    const t = setInterval(register, 1000);
    return () => clearInterval(t);
  }, []);

  // Size the window to the chosen shape and size (real pixels, not CSS pixels).
  useEffect(() => {
    const t = windowTarget({
      aspect,
      heightPx: settings.size,
      dpr: window.devicePixelRatio,
      chrome: { w: window.outerWidth - window.innerWidth, h: window.outerHeight - window.innerHeight },
      avail: { w: screen.availWidth, h: screen.availHeight },
    });
    if (isMaximised() || document.fullscreenElement) return;
    if (Math.abs(window.innerWidth - t.inner.w) > 1 || Math.abs(window.innerHeight - t.inner.h) > 1) {
      try {
        window.resizeTo(t.outer.w, t.outer.h);
        // Keep it on screen.
        const x = Math.min(window.screenX, screen.availWidth - t.outer.w);
        const y = Math.min(window.screenY, screen.availHeight - t.outer.h);
        if (x !== window.screenX || y !== window.screenY) window.moveTo(Math.max(0, x), Math.max(0, y));
      } catch {
        /* not allowed (e.g. opened as a tab) */
      }
    }
  }, [aspect, settings.size]);

  // Resized by hand: snap the height back to the shape once the drag ends.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!settingsRef.current.lockShape || document.fullscreenElement || isMaximised()) return;
        const want = Math.round(window.innerWidth / aspectRef.current);
        const d = want - window.innerHeight;
        if (Math.abs(d) > 1) {
          try {
            window.resizeBy(0, d);
          } catch {
            /* ignore */
          }
        }
      }, 350);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // The draw loop.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    let raf = 0;
    let lastStatus: Status | null = null;
    let lastBuffering = false;
    let lastCueKey = '';
    let lastCueBox = '';
    // HDR or not, read from the frames themselves (re-checked every second and on a new video).
    let hdrVideo: HTMLVideoElement | null = null;
    let hdrAt = 0;
    let hdrSeen: boolean | null = null;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const s = settingsRef.current;
      const opener = openerWindow();
      const feed = opener ? currentFeed() : null;
      const v = feed?.video ?? null;
      const live = !!v && v.videoWidth > 0 && v.readyState >= 2;
      const st: Status = !opener ? 'closed' : live ? 'live' : 'idle';
      if (st !== lastStatus) setStatus((lastStatus = st));
      const buf = live && !v!.paused && v!.readyState < 3;
      if (buf !== lastBuffering) setBuffering((lastBuffering = buf));

      const dpr = window.devicePixelRatio || 1;
      const W = window.innerWidth;
      const H = window.innerHeight;
      const bw = Math.round(W * dpr);
      const bh = Math.round(H * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      const video = live ? { w: v!.videoWidth, h: v!.videoHeight } : null;
      const area = s.picture === 'crop' ? feed?.pictureArea : null;
      const a = shapeAspect(s.shape, video, area);
      if (Math.abs(a - aspectRef.current) > 0.005) setAspect((aspectRef.current = a));
      const stage = fitRect({ w: W, h: H }, a);

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, bw, bh);
      const cues = cuesRef.current;
      if (!live || !feed || !video) {
        if (cues && lastCueKey) {
          cues.replaceChildren();
          lastCueKey = '';
        }
        return;
      }
      const r = pictureRects(stage, video, s.picture, area);
      ctx.save();
      ctx.beginPath();
      ctx.rect(stage.x * dpr, stage.y * dpr, stage.w * dpr, stage.h * dpr);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const now = performance.now();
      if (v !== hdrVideo || now - hdrAt > 1000) {
        if (v !== hdrVideo) hdrSeen = null;
        hdrVideo = v;
        hdrAt = now;
        hdrSeen = frameIsHdr(v!) ?? hdrSeen;
      }
      const isHdr = hdrSeen ?? feed.hdr;
      // HDR: brighten Chrome's dark HDR → SDR conversion (the SVG filter below holds the curve).
      ctx.filter = isHdr && hdrActive(s.hdrLevel, s.hdrLift) ? 'url(#opex-hdr)' : 'none';
      try {
        ctx.drawImage(v!, r.src.x, r.src.y, r.src.w, r.src.h, r.dst.x * dpr, r.dst.y * dpr, r.dst.w * dpr, r.dst.h * dpr);
      } catch {
        /* frame not ready */
      }
      ctx.filter = 'none';
      // Styled (ASS) subtitles: JASSUB's canvas covers the player's fitted frame.
      if (s.subtitles) {
        const styled = v!.parentElement?.querySelector<HTMLCanvasElement>('canvas.JASSUB');
        if (styled && styled.width > 0 && styled.height > 0) {
          try {
            ctx.drawImage(styled, r.frame.x * dpr, r.frame.y * dpr, r.frame.w * dpr, r.frame.h * dpr);
          } catch {
            /* ignore */
          }
        }
      }
      ctx.restore();

      // Plain subtitles: the cues the player shows, in its style, inside the visible picture.
      if (!cues) return;
      const list = s.subtitles ? showingCues(v!) : [];
      const key = list.map((c) => `${c.startTime}|${c.text}`).join('\n');
      const style = feed.subtitleStyle;
      const vis = { x: Math.max(r.visible.x, stage.x), y: Math.max(r.visible.y, stage.y), w: 0, h: 0 };
      vis.w = Math.min(r.visible.x + r.visible.w, stage.x + stage.w) - vis.x;
      vis.h = Math.min(r.visible.y + r.visible.h, stage.y + stage.h) - vis.y;
      const fontPx = Math.max(14, Math.round(stage.h * 0.045)) * cueScale(style);
      const top = style.position === 'top';
      const box = [vis.x, vis.y, vis.w, vis.h, fontPx, top, cueLift(style), JSON.stringify(style)].join(',');
      if (box !== lastCueBox) {
        lastCueBox = box;
        Object.assign(cues.style, {
          left: `${vis.x}px`,
          width: `${vis.w}px`,
          top: top ? `${vis.y + vis.h * 0.03}px` : '',
          bottom: top ? '' : `${window.innerHeight - (vis.y + vis.h) + vis.h * ((5 + cueLift(style)) / 100)}px`,
          fontSize: `${fontPx}px`,
        });
        lastCueKey = ''; // restyle the lines too
      }
      if (key === lastCueKey) return;
      lastCueKey = key;
      const lineStyle = cuePreviewStyle(style);
      const lines = list.map((c) => {
        const line = document.createElement('div');
        const span = document.createElement('span');
        Object.assign(span.style, lineStyle, { padding: '0.05em 0.3em', lineHeight: '1.25', whiteSpace: 'pre-line', boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone' });
        if (typeof c.getCueAsHTML === 'function') span.append(document.importNode(c.getCueAsHTML(), true));
        else span.textContent = c.text;
        line.append(span);
        return line;
      });
      cues.replaceChildren(...lines);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  const hdrValues = useMemo(() => hdrTable(settings.hdrLevel, settings.hdrLift), [settings.hdrLevel, settings.hdrLift]);

  // Double-click: full screen (e.g. on a second 16:9 monitor).
  const onDoubleClick = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  };

  return (
    <div className="fixed inset-0 cursor-none overflow-hidden bg-black text-white select-none" onDoubleClick={onDoubleClick} data-testid="stream-window">
      <h1 className="sr-only">opex stream</h1>
      <svg width="0" height="0" className="absolute" aria-hidden>
        <filter id="opex-hdr" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues={hdrValues} />
            <feFuncG type="table" tableValues={hdrValues} />
            <feFuncB type="table" tableValues={hdrValues} />
          </feComponentTransfer>
        </filter>
      </svg>
      <canvas ref={canvasRef} className="absolute inset-0 size-full" data-testid="stream-canvas" />
      <div ref={cuesRef} className="pointer-events-none absolute flex flex-col items-center text-center" aria-live="off" />
      {status !== 'live' ? (
        <div className="absolute inset-0 grid place-items-center">
          <div className="flex flex-col items-center gap-3 text-center">
            <Logo className="scale-150 text-white" />
            <p className="mt-3 text-sm text-white/60">{status === 'closed' ? 'opex was closed. Close this window, or open the stream window again from the player.' : 'Nothing playing'}</p>
          </div>
        </div>
      ) : null}
      {buffering ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Spinner className="size-10 text-white/80" />
        </div>
      ) : null}
    </div>
  );
}

