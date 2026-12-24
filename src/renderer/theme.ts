/** Appearance: a colour theme and light, dark or "match Windows". Kept on this PC (browser storage). */
export type ThemeName = 'honey' | 'sky' | 'ocean' | 'forest' | 'teal' | 'graphite' | 'navy';
export type ThemeMode = 'light' | 'dark' | 'system';
export interface Appearance {
  theme: ThemeName;
  mode: ThemeMode;
  sidebar: 'open' | 'collapsed';
}

export const THEMES: { id: ThemeName; name: string; feel: string }[] = [
  { id: 'honey', name: 'Honey', feel: 'Black and yellow' },
  { id: 'sky', name: 'Sky', feel: 'White and sky blue' },
  { id: 'ocean', name: 'Ocean', feel: 'Navy and blue' },
  { id: 'forest', name: 'Forest', feel: 'Deep green and soft green' },
  { id: 'teal', name: 'Teal', feel: 'Dark teal and aqua' },
  { id: 'graphite', name: 'Graphite', feel: 'Grey and steel blue' },
  { id: 'navy', name: 'Navy & Silver', feel: 'Dark navy and silver' }
];

const KEY = 'autohive.appearance';
const DEFAULT: Appearance = { theme: 'honey', mode: 'light', sidebar: 'open' };

export function loadAppearance(): Appearance {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const theme = THEMES.some((t) => t.id === raw.theme) ? raw.theme : DEFAULT.theme;
    const mode = ['light', 'dark', 'system'].includes(raw.mode) ? raw.mode : DEFAULT.mode;
    return { theme, mode, sidebar: raw.sidebar === 'collapsed' ? 'collapsed' : 'open' };
  } catch {
    return { ...DEFAULT };
  }
}

const listeners = new Set<(a: Appearance) => void>();
let current = DEFAULT;
const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function paint(a: Appearance): void {
  const dark = a.mode === 'dark' || (a.mode === 'system' && !!media?.matches);
  const root = document.documentElement;
  root.dataset.theme = a.theme;
  root.dataset.mode = dark ? 'dark' : 'light';
}

export function applyAppearance(a: Appearance = loadAppearance()): void {
  current = a;
  paint(a);
}

export function setAppearance(change: Partial<Appearance>): Appearance {
  current = { ...current, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage unavailable: the choice lasts until restart */
  }
  paint(current);
  for (const l of listeners) l(current);
  return current;
}

export function onAppearance(cb: (a: Appearance) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export const getAppearance = () => current;

// "Match Windows" follows the Windows setting while the app runs.
media?.addEventListener?.('change', () => current.mode === 'system' && paint(current));
