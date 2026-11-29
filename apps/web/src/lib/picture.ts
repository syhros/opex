/**
 * Player picture modes. "fit" shows the whole frame; "crop" zooms in on the real picture when
 * black bars are baked into the video (a 2.39:1 film in a 16:9 frame fills a 21:9 screen);
 * "fill" covers the screen, trimming whatever doesn't fit.
 */
export type PictureMode = 'fit' | 'crop' | 'fill';
export const PICTURE_MODES: PictureMode[] = ['fit', 'crop', 'fill'];

type Area = { top: number; bottom: number; left: number; right: number } | null | undefined;
type Size = { w: number; h: number };

const KEY = 'opex:picture-mode';

/** The mode chosen on this device (different screens want different modes). */
export function readPictureMode(): PictureMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'crop' || v === 'fill' ? v : 'fit';
  } catch {
    return 'fit';
  }
}

export function storePictureMode(mode: PictureMode): void {
  try {
    if (mode === 'fit') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {
    /* ignore */
  }
}

export function hasBars(area: Area): boolean {
  return !!area && area.top + area.bottom + area.left + area.right > 0;
}

/** Aspect ratio of the real picture inside the frame (e.g. 2.39 for a letterboxed scope film). */
export function pictureAspect(video: Size, area: Area): number {
  if (!(video.w > 0 && video.h > 0)) return 0;
  const a = area ?? { top: 0, bottom: 0, left: 0, right: 0 };
  return (video.w * (1 - a.left - a.right)) / (video.h * (1 - a.top - a.bottom));
}

/**
 * For "crop": the CSS scale and offset (px) that make the bar-free picture fill as much of the
 * player as it can without cutting into it, on top of object-fit: contain. null = no change.
 */
export function cropTransform(box: Size, video: Size, area: Area): { scale: number; x: number; y: number } | null {
  if (!hasBars(area) || !(box.w > 0 && box.h > 0 && video.w > 0 && video.h > 0)) return null;
  const a = area!;
  const frameAspect = video.w / video.h;
  const fw = frameAspect > box.w / box.h ? box.w : box.h * frameAspect;
  const fh = fw / frameAspect;
  const aw = fw * (1 - a.left - a.right);
  const ah = fh * (1 - a.top - a.bottom);
  const scale = Math.min(box.w / aw, box.h / ah);
  if (scale <= 1.001) return null;
  // Offset of the picture's centre from the frame's centre (uneven bars), scaled with it.
  const ox = (fw * (a.left - a.right)) / 2;
  const oy = (fh * (a.top - a.bottom)) / 2;
  return { scale, x: -ox * scale, y: -oy * scale };
}

export function pictureModeLabel(mode: PictureMode, video: Size, area: Area): string {
  if (mode === 'fit') return 'Fit: whole picture';
  if (mode === 'fill') return 'Fill screen (edges trimmed)';
  if (!hasBars(area)) return 'Crop bars: none in this video';
  return `Crop bars: ${pictureAspect(video, area).toFixed(2)}:1 picture`;
}
