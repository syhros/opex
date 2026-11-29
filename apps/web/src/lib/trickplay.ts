import type { TrickplayInfo } from '@opex/shared';

export interface TrickplayTile {
  url: string;
  /** CSS background-position offsets (px, negative). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Full sprite sheet size (for background-size). */
  sheetWidth: number;
  sheetHeight: number;
}

/** Locate the sprite tile for time `t` (seconds). Tile index = floor(t / interval). */
export function trickplayTile(info: TrickplayInfo, t: number): TrickplayTile | null {
  if (!info || info.intervalS <= 0 || info.columns <= 0 || info.rows <= 0 || info.count <= 0) return null;
  const index = Math.min(info.count - 1, Math.max(0, Math.floor(t / info.intervalS)));
  const perSheet = info.columns * info.rows;
  const sheet = Math.floor(index / perSheet);
  const within = index % perSheet;
  const col = within % info.columns;
  const row = Math.floor(within / info.columns);
  return {
    url: info.urlTemplate.replace('{index}', String(sheet)),
    x: -col * info.tileWidth,
    y: -row * info.tileHeight,
    width: info.tileWidth,
    height: info.tileHeight,
    sheetWidth: info.columns * info.tileWidth,
    sheetHeight: info.rows * info.tileHeight,
  };
}
