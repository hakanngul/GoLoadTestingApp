// Tests for the instance palette helpers (src/lib/palettes.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_PALETTE, isPaletteId, loadPalette, PALETTES, PALETTE_KEY, savePalette } from '../src/lib/palettes.ts';

test('palettes are unique and every one has swatches for both themes', () => {
  assert.equal(new Set(PALETTES.map((p) => p.id)).size, PALETTES.length);
  assert.ok(PALETTES.some((p) => p.id === DEFAULT_PALETTE));
  for (const p of PALETTES) {
    assert.equal(p.swatch.light.length, 3);
    assert.equal(p.swatch.dark.length, 3);
  }
});

test('isPaletteId', () => {
  assert.ok(isPaletteId('blue') && isPaletteId('graphite') && isPaletteId('yellow'));
  assert.ok(!isPaletteId('hotpink') && !isPaletteId(null) && !isPaletteId(undefined));
});

test('load/save fall back to the default and survive missing storage', () => {
  const saved = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    assert.equal(loadPalette(), DEFAULT_PALETTE);
    savePalette('blue'); // must not throw
    const m = new Map();
    globalThis.localStorage = {
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => m.set(k, v),
      removeItem: (k) => m.delete(k),
    };
    savePalette('teal');
    assert.equal(loadPalette(), 'teal');
    savePalette('yellow'); // default is not stored
    assert.equal(m.has(PALETTE_KEY), false);
    m.set(PALETTE_KEY, 'bogus');
    assert.equal(loadPalette(), DEFAULT_PALETTE);
  } finally {
    if (saved === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = saved;
  }
});
