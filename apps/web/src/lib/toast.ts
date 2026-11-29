/** Global toast store: call toast({...}) anywhere; <Toaster/> (lazy) renders them. */
import { createStore } from './store';

export interface ToastOptions {
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  variant?: 'default' | 'error' | 'success';
  durationMs?: number;
}

export interface ToastItem extends ToastOptions {
  id: number;
  open: boolean;
}

export const toastStore = createStore<ToastItem[]>([]);
let nextId = 1;

export function toast(opts: ToastOptions): number {
  const id = nextId++;
  toastStore.set((prev) => [...prev.slice(-2), { ...opts, id, open: true }]);
  return id;
}

export function dismissToast(id: number): void {
  toastStore.set((prev) => prev.map((t) => (t.id === id ? { ...t, open: false } : t)));
  setTimeout(() => toastStore.set((prev) => prev.filter((t) => t.id !== id)), 400);
}
