/**
 * Responsive artwork with a blurhash placeholder. Reserves its box via aspect-ratio and the
 * img width/height attributes (no layout shift); lazy by default, eager+high priority for heroes.
 */
import type { ImageRef } from '@opex/shared';
import { imageSrcSet, imageUrl } from '@/lib/images';
import { ItemScopeContext } from '@/lib/itemScope';
import { currentScope } from '@/lib/serverScope';
import { memo, useContext, useState, type ReactNode } from 'react';
import { blurhashToDataUrl } from '@/lib/blurhash';
import { cn } from '@/lib/cn';

const ASPECT = {
  poster: { cls: 'aspect-[2/3]', w: 2, h: 3 },
  landscape: { cls: 'aspect-video', w: 16, h: 9 },
  square: { cls: 'aspect-square', w: 1, h: 1 },
  backdrop: { cls: 'aspect-video', w: 16, h: 9 },
  free: { cls: '', w: 16, h: 9 },
} as const;

interface ArtworkProps {
  image: ImageRef | null | undefined;
  alt: string;
  aspect?: keyof typeof ASPECT;
  sizes: string;
  /** Default src width (fallback for browsers without srcset support). */
  width?: number;
  priority?: boolean;
  className?: string;
  imgClassName?: string;
  /** Rendered when there's no image (e.g. a styled title). */
  fallback?: ReactNode;
  widths?: readonly number[];
  rounded?: boolean;
  /**
   * Fade the picture in once it loads. Off in the library grid: a fast scroll loads dozens at
   * once, and each fade is a layer for the browser to composite, which made scrolling stutter.
   */
  fade?: boolean;
}

export const Artwork = memo(function Artwork({
  image,
  alt,
  aspect = 'poster',
  sizes,
  width = 320,
  priority,
  className,
  imgClassName,
  fallback,
  widths,
  rounded = true,
  fade = true,
}: ArtworkProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const itemScope = useContext(ItemScopeContext);
  const scope = itemScope === undefined ? currentScope() : itemScope;
  const a = ASPECT[aspect];
  const placeholder = image ? blurhashToDataUrl(image.blurhash) : null;
  return (
    <div
      className={cn('relative overflow-hidden bg-bg-2', a.cls, rounded && 'rounded-md', className)}
      style={placeholder ? { backgroundImage: `url(${placeholder})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
    >
      {image && !failed ? (
        <img
          src={imageUrl(image.id, width, 'webp', scope)}
          srcSet={imageSrcSet(image.id, widths, 'webp', scope)}
          sizes={sizes}
          alt={alt}
          width={image.width ?? a.w * 100}
          height={image.height ?? a.h * 100}
          loading={priority ? 'eager' : 'lazy'}
          decoding={priority ? 'sync' : 'async'}
          // fetchpriority is a valid attribute; React 19 knows it as fetchPriority
          fetchPriority={priority ? 'high' : 'auto'}
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={cn(
            'absolute inset-0 size-full object-cover',
            fade && 'transition-opacity duration-[var(--dur-slow)] ease-out',
            !fade || loaded || priority ? 'opacity-100' : 'opacity-0',
            imgClassName,
          )}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center p-3 text-center">{fallback}</div>
      )}
    </div>
  );
});

/** A title-text fallback for missing posters. */
export function TitleFallback({ title, year }: { title: string; year?: number | null }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <span className="line-clamp-3 text-sm font-semibold text-fg-1">{title}</span>
      {year ? <span className="text-xs text-fg-2">{year}</span> : null}
    </div>
  );
}
