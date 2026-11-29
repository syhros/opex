/**
 * Artwork URL helpers. Mirrors imageUrl/imageSrcSet in @opex/shared (parity is unit-tested) so the
 * entry chunk doesn't have to evaluate the shared package (its zod schemas) on first paint.
 * On a friend's server's pages (/s/<id>/…) the images come through this server's proxy.
 */
import { currentScope, scopedImagePath } from './serverScope';

export const IMAGE_WIDTHS = [160, 240, 320, 480, 640, 960, 1280, 1920] as const;

export function imageUrl(id: number, width: number, format: 'webp' | 'avif' | 'jpeg' = 'webp', scope: number | null = currentScope()): string {
  return scopedImagePath(`/img/${id}?w=${width}&f=${format}`, scope);
}

export function imageSrcSet(id: number, widths: readonly number[] = IMAGE_WIDTHS, format: 'webp' | 'avif' = 'webp', scope: number | null = currentScope()): string {
  return widths.map((w) => `${imageUrl(id, w, format, scope)} ${w}w`).join(', ');
}
