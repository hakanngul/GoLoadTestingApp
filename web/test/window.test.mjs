// The default report window is the whole run. These tests pin the default
// and guard against window kinds being hard-coded outside the helpers.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_WINDOW, isDefaultWindow, parseWindow } from '../src/lib/report.ts';

test('default window is the whole run', () => {
  assert.deepEqual(DEFAULT_WINDOW, { kind: 'full' });
  assert.deepEqual(parseWindow(new URLSearchParams('')), DEFAULT_WINDOW);
  assert.equal(isDefaultWindow(DEFAULT_WINDOW), true);
  assert.equal(isDefaultWindow({ kind: 'full' }), true);
  assert.equal(isDefaultWindow({ kind: 'steady' }), false);
  assert.equal(isDefaultWindow({ kind: 'custom', from: 10, to: 20 }), false);
});

const srcDir = new URL('../src/', import.meta.url);
const allowed = new Set(['lib/report.ts', 'components/report.tsx', 'api/types.ts']);
const banned = [/kind:\s*'(steady|full)'/, /(===|!==)\s*'(steady|full)'/];

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const u = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
    if (e.isDirectory()) yield* walk(u);
    else if (/\.tsx?$/.test(e.name)) yield u;
  }
}

test('architecture: window kinds are only spelled out in lib/report.ts and the window control', () => {
  const root = fileURLToPath(srcDir);
  const hits = [];
  for (const u of walk(srcDir)) {
    const path = fileURLToPath(u);
    const rel = path.slice(root.length);
    if (allowed.has(rel)) continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (banned.some((re) => re.test(line))) hits.push(`src/${rel}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(hits, [], `use DEFAULT_WINDOW / isDefaultWindow instead:\n${hits.join('\n')}`);
});
