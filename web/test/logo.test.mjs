// The logo is an SVG with three colour roles that the app recolours with CSS
// variables (src/assets/testing-logo.svg, styles.css .brand-logo-svg). These
// tests keep a replaced logo file from silently losing that.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const svg = readFileSync(fileURLToPath(new URL('../src/assets/testing-logo.svg', import.meta.url)), 'utf8');
const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8');

test('the logo has the three colour roles, each in its own group', () => {
  for (const [id, cls] of [
    ['yellow-elements', 'logo-yellow'],
    ['white-t', 'logo-white'],
    ['speedometer-details', 'logo-dark'],
  ]) {
    assert.match(svg, new RegExp(`<g id="${id}" class="${cls}"`), id);
  }
});

test('the logo colours are CSS variables with a fallback, so the app can override them', () => {
  assert.match(svg, /\.logo-yellow\s*\{\s*fill:\s*var\(--logo-accent,\s*#fcdd01\)/);
  assert.match(svg, /\.logo-white\s*\{\s*fill:\s*var\(--logo-light,\s*#ffffff\)/);
  assert.match(svg, /\.logo-dark\s*\{\s*fill:\s*var\(--logo-dark,\s*#111111\)/);
  assert.match(svg, /viewBox="0 0 960 141"/);
  assert.doesNotMatch(svg, /<image/); // vector only
});

test('the app ties the logo accent to the palette brand colour and flips the T on the light theme', () => {
  assert.match(css, /\.brand-logo-svg\s*\{[^}]*--logo-accent:\s*var\(--color-brand\)/s);
  assert.match(css, /:root\[data-theme='light'\]\s+\.brand-logo-svg\s*\{[^}]*--logo-light:/s);
});
