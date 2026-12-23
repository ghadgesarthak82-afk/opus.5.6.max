import { useSyncExternalStore } from 'react';
import type { TimeId } from './sky';
import { readStore } from './util';

export type Phase = 'loading' | 'menu' | 'playing' | 'paused' | 'over';
export type Quality = 'low' | 'medium' | 'high';

export interface UiState {
  phase: Phase;
  progress: number;
  label: string;
  error: string | null;
  car: number;
  paint: number;
  time: TimeId;
  quality: Quality;
  muted: boolean;
  camera: string;
  best: number;
  toast: { id: number; title: string; sub: string; hot: boolean } | null;
  result: { reason: 'crash' | 'crossing'; score: number; dist: number; top: number; near: number; record: boolean } | null;
}

let state: UiState = {
  phase: 'loading', progress: 0, label: 'Loading', error: null, car: 0, paint: 0, time: 'day', quality: 'high', muted: false, camera: 'Chase',
  best: readStore('boulevard.best', 0), toast: null, result: null,
};
const listeners = new Set<() => void>();

export const store = {
  get: () => state,
  set(p: Partial<UiState>) {
    state = { ...state, ...p };
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
export const useUi = () => useSyncExternalStore((l) => store.subscribe(l), store.get);

/** Values that change every frame. The HUD reads them directly without re-rendering React. */
export const live = { speed: 0, rpm: 0, gear: 1, redline: 9000, nitro: 1, damage: 0, score: 0, dist: 0, combo: 1, comboT: 0, wrong: false, boosting: false };
