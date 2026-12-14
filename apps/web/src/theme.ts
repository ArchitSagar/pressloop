import { useCallback, useEffect, useState } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'pl-theme';
const mq = () => matchMedia('(prefers-color-scheme: dark)');

export const readPref = (): ThemePref => {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
};
export const resolve = (p: ThemePref): 'light' | 'dark' => (p === 'system' ? (mq().matches ? 'dark' : 'light') : p);

export function applyTheme(p: ThemePref) {
  const t = resolve(p);
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#12161c' : '#1d5c58');
}

export function useTheme() {
  const [pref, setPref] = useState<ThemePref>(readPref);
  const [, tick] = useState(0);
  useEffect(() => { applyTheme(pref); }, [pref]);
  useEffect(() => { const m = mq(); const h = () => { applyTheme(readPref()); tick((n) => n + 1); }; m.addEventListener('change', h); return () => m.removeEventListener('change', h); }, []);
  const set = useCallback((p: ThemePref) => { if (p === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, p); window.dispatchEvent(new Event('pl-theme')); }, []);
  useEffect(() => { const h = () => setPref(readPref()); window.addEventListener('pl-theme', h); return () => window.removeEventListener('pl-theme', h); }, []);
  return { pref, set, resolved: resolve(pref) };
}
