// Instance colour palette (Settings > Appearance).
//
// A superadmin picks one palette for the whole instance. The server serves
// it at GET /api/appearance; the UI sets it as data-palette on <html>, and
// the matching token overrides live in styles.css. The last known palette
// is cached in localStorage so the first paint after a reload already has
// the right colours (index.html applies it inline, like the theme).
import { t } from '../i18n/index.ts';

export type PaletteId = 'yellow' | 'blue' | 'teal' | 'purple' | 'graphite';

export const PALETTE_KEY = 'goload.palette';
export const DEFAULT_PALETTE: PaletteId = 'yellow';

export interface PaletteInfo {
  id: PaletteId;
  label: string;
  description: string;
  /** Preview swatches (brand fill, hover, soft background) for each theme. */
  swatch: { light: [string, string, string]; dark: [string, string, string] };
}

// label / description are getters so they follow the UI language at read time.
export const PALETTES: PaletteInfo[] = [
  {
    id: 'yellow',
    get label() {
      return t('settings:palettes.yellow.label');
    },
    get description() {
      return t('settings:palettes.yellow.description');
    },
    swatch: { light: ['#fee306', '#e6cb00', '#fff8cc'], dark: ['#fee306', '#e6cb00', '#28230c'] },
  },
  {
    id: 'blue',
    get label() {
      return t('settings:palettes.blue.label');
    },
    get description() {
      return t('settings:palettes.blue.description');
    },
    swatch: { light: ['#2563eb', '#1d4ed8', '#e8f0fe'], dark: ['#2563eb', '#3b7bf0', '#16243d'] },
  },
  {
    id: 'teal',
    get label() {
      return t('settings:palettes.teal.label');
    },
    get description() {
      return t('settings:palettes.teal.description');
    },
    swatch: { light: ['#0f766e', '#115e59', '#e1f5f2'], dark: ['#0f766e', '#0d9488', '#0f2a28'] },
  },
  {
    id: 'purple',
    get label() {
      return t('settings:palettes.purple.label');
    },
    get description() {
      return t('settings:palettes.purple.description');
    },
    swatch: { light: ['#7c3aed', '#6d28d9', '#f1ebfe'], dark: ['#7c3aed', '#8b5cf6', '#231a3d'] },
  },
  {
    id: 'graphite',
    get label() {
      return t('settings:palettes.graphite.label');
    },
    get description() {
      return t('settings:palettes.graphite.description');
    },
    swatch: { light: ['#374151', '#1f2937', '#eceef2'], dark: ['#e5e7eb', '#f3f4f6', '#242833'] },
  },
];

export function isPaletteId(v: unknown): v is PaletteId {
  return typeof v === 'string' && PALETTES.some((p) => p.id === v);
}

/** The cached palette, or the default. */
export function loadPalette(): PaletteId {
  try {
    const v = localStorage.getItem(PALETTE_KEY);
    return isPaletteId(v) ? v : DEFAULT_PALETTE;
  } catch {
    return DEFAULT_PALETTE;
  }
}

export function savePalette(p: PaletteId): void {
  try {
    if (p === DEFAULT_PALETTE) localStorage.removeItem(PALETTE_KEY);
    else localStorage.setItem(PALETTE_KEY, p);
  } catch {
    /* storage unavailable: the palette lasts for this page only */
  }
}

/** Sets data-palette on <html> (an unknown id falls back to the default). */
export function applyPalette(p: string): PaletteId {
  const id = isPaletteId(p) ? p : DEFAULT_PALETTE;
  document.documentElement.dataset.palette = id;
  return id;
}
