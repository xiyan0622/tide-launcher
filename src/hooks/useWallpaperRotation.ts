import { useCallback, useEffect, useRef, useState } from 'react';
import type { WallpaperAsset } from '../data/wallpapers';
import { WALLPAPERS } from '../data/wallpapers';
import { shuffledOrder, WALLPAPER_INTERVAL_MS } from '../lib/tideWallpapers';

export type WallpaperRotationMode = 'interval' | 'random' | 'fixed';

export interface WallpaperRotationOptions {
  /** How the reel advances: timed interval, one random pick per launch, or a fixed image. */
  mode?: WallpaperRotationMode;
  intervalMs?: number;
  /** Wallpaper key remembered in `fixed` mode. */
  fixedKey?: string | null;
  /** Asset → stable key (asset id for built-in/pack art, file path for custom images). */
  getKey?: (asset: WallpaperAsset) => string;
  /** Called in `fixed` mode whenever a new image becomes current. */
  onFixedKey?: (key: string) => void;
}

export interface WallpaperRotation {
  current: WallpaperAsset;
  previous: WallpaperAsset | null;
  goNext: () => void;
  goPrevious: () => void;
  paused: boolean;
  togglePaused: () => void;
  position: number;
  total: number;
  transitionKey: number;
}

/**
 * Wallpaper reel shared by the built-in scenes, the fetched official pack and
 * the user's own local images. Interval mode advances on a shuffled reel,
 * random mode reshuffles on every launch, and fixed mode stays on the
 * remembered image until the user pages to another one.
 */
export function useWallpaperRotation(
  pool: WallpaperAsset[] = WALLPAPERS,
  options: WallpaperRotationOptions = {},
): WallpaperRotation {
  const { mode = 'interval', intervalMs = WALLPAPER_INTERVAL_MS, fixedKey = null } = options;
  const list = pool.length > 0 ? pool : WALLPAPERS;
  const keyOfRef = useRef(options.getKey ?? ((asset: WallpaperAsset) => asset.id));
  keyOfRef.current = options.getKey ?? ((asset: WallpaperAsset) => asset.id);
  const fixedKeyRef = useRef(fixedKey);
  fixedKeyRef.current = fixedKey;
  const onFixedKeyRef = useRef(options.onFixedKey);
  onFixedKeyRef.current = options.onFixedKey;

  const [order, setOrder] = useState<number[]>(() => shuffledOrder(list.length));
  const [cursor, setCursor] = useState(0);
  const [paused, setPaused] = useState(false);
  const orderRef = useRef(order);
  orderRef.current = order;
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;

  // Reset the reel whenever the pool or rotation mode changes.
  useEffect(() => {
    const length = list.length;
    if (length === 0) return;
    if (mode === 'fixed') {
      const key = fixedKeyRef.current;
      const match = key ? list.findIndex((asset) => keyOfRef.current(asset) === key) : -1;
      const previousOrder = orderRef.current;
      const previousIndex =
        previousOrder.length > 0
          ? (previousOrder[
              ((cursorRef.current % previousOrder.length) + previousOrder.length) %
                previousOrder.length
            ] ?? 0)
          : 0;
      setOrder(list.map((_, index) => index));
      setCursor(match >= 0 ? match : Math.min(previousIndex, length - 1));
    } else {
      setOrder(shuffledOrder(length));
      setCursor(0);
    }
  }, [list, mode, fixedKey]);

  const persistFixedKey = useCallback(
    (index: number) => {
      if (mode !== 'fixed' || list.length === 0) return;
      const normalized = ((index % list.length) + list.length) % list.length;
      const asset = list[orderRef.current[normalized] ?? normalized];
      if (asset) onFixedKeyRef.current?.(keyOfRef.current(asset));
    },
    [mode, list],
  );
  const goNext = useCallback(() => {
    const next = cursorRef.current + 1;
    persistFixedKey(next);
    setCursor(next);
  }, [persistFixedKey]);
  const goPrevious = useCallback(() => {
    const next = cursorRef.current === 0 ? list.length - 1 : cursorRef.current - 1;
    persistFixedKey(next);
    setCursor(next);
  }, [list.length, persistFixedKey]);
  const togglePaused = useCallback(() => setPaused((value) => !value), []);

  const total = list.length;
  const normalized = ((cursor % total) + total) % total;
  const currentOrder = order[normalized] ?? normalized;
  const previousOrder = order[(((cursor - 1) % total) + total) % total] ?? 0;
  const previousPlaylist = order.length === list.length;
  const current = list[currentOrder] ?? list[0];
  const previous = cursor > 0 && previousPlaylist ? list[previousOrder] ?? null : null;

  useEffect(() => {
    if (mode !== 'interval' || paused || list.length < 2) return;
    const timer = window.setTimeout(() => setCursor((value) => value + 1), intervalMs);
    return () => window.clearTimeout(timer);
  }, [cursor, order, intervalMs, paused, mode, list.length]);

  return {
    current,
    previous,
    goNext,
    goPrevious,
    paused,
    togglePaused,
    position: normalized + 1,
    total,
    transitionKey: cursor,
  };
}
