// Tests for the "Find the limit" (stress) helpers (src/lib/stress.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeWindowChip,
  breakpointLevel,
  breakpointReason,
  breakpointUnit,
  buildStressOverride,
  defaultStressForm,
  generatorCpuPct,
  minWindowSeconds,
  STRESS_WINDOW_CHIPS_MIN,
  stressProfile,
  windowMinText,
  windowSeconds,
} from '../src/lib/stress.ts';

const form = (patch = {}) => ({ ...defaultStressForm('users'), ...patch });

test('defaults send only mode, ceiling, from and window (no stress object)', () => {
  const { load, errors } = buildStressOverride(form());
  assert.deepEqual(errors, {});
  assert.deepEqual(load, { mode: 'stress', users: 200, from: 1, window_ms: 300000 });
  assert.ok(!('stress' in load));
  // The ramp fields are never sent with stress.
  assert.ok(!('ramp_up_ms' in load) && !('hold_ms' in load) && !('ramp_down_ms' in load));
});

test('open model sends rate instead of users', () => {
  const { load } = buildStressOverride({ ...defaultStressForm('rate'), ceiling: '80', from: '5', windowMin: '10' });
  assert.deepEqual(load, { mode: 'stress', rate: 80, from: 5, window_ms: 600000 });
});

test('only stress keys that differ from the defaults are sent', () => {
  const one = buildStressOverride(form({ errorRatePct: '10' })).load;
  assert.deepEqual(one.stress, { error_rate: 0.1 });
  assert.deepEqual(buildStressOverride(form({ errorRatePct: '7.5' })).load.stress, { error_rate: 0.075 });
  assert.deepEqual(buildStressOverride(form({ p95Factor: '3' })).load.stress, { p95_factor: 3 });
  assert.deepEqual(buildStressOverride(form({ p95Ms: '800' })).load.stress, { p95_ms: 800 });
  assert.deepEqual(buildStressOverride(form({ sustainS: '20' })).load.stress, { sustain_s: 20 });
  assert.deepEqual(buildStressOverride(form({ warmupS: '60' })).load.stress, { warmup_s: 60 });
  assert.deepEqual(buildStressOverride(form({ stopAtBreak: false })).load.stress, { continue: true });
  assert.deepEqual(buildStressOverride(form({ errorRatePct: '2', p95Ms: '500', stopAtBreak: false })).load.stress, {
    error_rate: 0.02,
    p95_ms: 500,
    continue: true,
  });
  // Explicit defaults and an unused (empty or 0) p95 limit leave the key out.
  assert.ok(!('stress' in buildStressOverride(form({ errorRatePct: '5', p95Factor: '5', sustainS: '10', warmupS: '30', p95Ms: '0' })).load));
});

test('validation mirrors the server rules', () => {
  const keys = (patch) => Object.keys(buildStressOverride(form(patch)).errors).sort();
  assert.deepEqual(keys({}), []);
  // ceiling
  assert.deepEqual(keys({ ceiling: '' }), ['load.users']);
  assert.deepEqual(keys({ ceiling: '1.5' }), ['load.users']);
  assert.deepEqual(keys({ ceiling: '100001' }), ['load.users']);
  assert.deepEqual(keys({ ceiling: '100000' }), []);
  assert.deepEqual(Object.keys(buildStressOverride({ ...form({ ceiling: '0' }), unit: 'rate' }).errors), ['load.rate']);
  // from must be a whole number >= 1 and below the ceiling
  assert.deepEqual(keys({ from: '0' }), ['load.from']);
  assert.deepEqual(keys({ from: '200' }), ['load.from']);
  assert.deepEqual(keys({ from: '199' }), []);
  assert.deepEqual(keys({ from: 'x' }), ['load.from']);
  // criteria
  assert.deepEqual(keys({ errorRatePct: '0' }), ['load.stress.error_rate']);
  assert.deepEqual(keys({ errorRatePct: '101' }), ['load.stress.error_rate']);
  assert.deepEqual(keys({ errorRatePct: '100' }), []);
  assert.deepEqual(keys({ p95Factor: '0.9' }), ['load.stress.p95_factor']);
  assert.deepEqual(keys({ p95Factor: '1' }), []);
  assert.deepEqual(keys({ p95Ms: '-1' }), ['load.stress.p95_ms']);
  assert.deepEqual(keys({ sustainS: '0' }), ['load.stress.sustain_s']);
  assert.deepEqual(keys({ sustainS: '601' }), ['load.stress.sustain_s']);
  assert.deepEqual(keys({ sustainS: '600', windowMin: '15' }), []);
  assert.deepEqual(keys({ sustainS: '600' }), ['load.window_ms']); // 5 min < 30 + 600 + 5 s
  assert.deepEqual(keys({ warmupS: '3601' }), ['load.stress.warmup_s']);
  assert.deepEqual(keys({ warmupS: '0' }), ['load.stress.warmup_s']);
  const bad = buildStressOverride(form({ ceiling: '0', errorRatePct: '' }));
  assert.equal(bad.load, undefined);
});

test('window: minimum is warm-up + sustain + 5 s, maximum 2 h', () => {
  assert.equal(minWindowSeconds(form()), 45);
  assert.equal(minWindowSeconds(form({ warmupS: '60', sustainS: '20' })), 85);
  // A field that is not valid yet counts with its default.
  assert.equal(minWindowSeconds(form({ warmupS: '', sustainS: 'x' })), 45);

  const keys = (windowMin, patch = {}) => Object.keys(buildStressOverride(form({ windowMin, ...patch })).errors);
  assert.deepEqual(keys('0.75'), []); // 45 s: exactly the minimum
  assert.deepEqual(keys('0.7'), ['load.window_ms']); // 42 s
  assert.deepEqual(keys('120'), []); // 2 h
  assert.deepEqual(keys('120.1'), ['load.window_ms']);
  assert.deepEqual(keys(''), ['load.window_ms']);
  assert.deepEqual(keys('abc'), ['load.window_ms']);
  assert.deepEqual(keys('0'), ['load.window_ms']);
  // A longer warm-up raises the minimum: 5 min is not enough for a 5 min warm-up.
  assert.deepEqual(keys('5', { warmupS: '300' }), ['load.window_ms']);
  assert.deepEqual(keys('6', { warmupS: '300' }), []);
  assert.equal(buildStressOverride(form({ windowMin: '0.75' })).load.window_ms, 45000);
  assert.equal(buildStressOverride(form({ windowMin: '2.5' })).load.window_ms, 150000);
});

test('window chips', () => {
  assert.deepEqual([...STRESS_WINDOW_CHIPS_MIN], [5, 10, 15]);
  assert.equal(activeWindowChip({ windowMin: '5' }), 5);
  assert.equal(activeWindowChip({ windowMin: '15' }), 15);
  assert.equal(activeWindowChip({ windowMin: '7' }), null);
  assert.equal(activeWindowChip({ windowMin: '' }), null);
  assert.equal(windowMinText(10), '10');
  assert.equal(windowMinText(0.75), '0.75');
  assert.equal(windowSeconds({ windowMin: '5' }), 300);
  assert.ok(Number.isNaN(windowSeconds({ windowMin: '-1' })));
  assert.ok(Number.isNaN(windowSeconds({ windowMin: '' })));
});

test('stressProfile mirrors ApplyLoad: 1 s to the start level, then a linear rise', () => {
  assert.deepEqual(stressProfile(form({ from: '10', ceiling: '100', windowMin: '5' })), {
    points: [
      { t: 0, target: 0 },
      { t: 1, target: 10 },
      { t: 301, target: 100 },
    ],
    model: 'closed',
    total: 301,
    peak: 100,
  });
  assert.equal(stressProfile({ ...defaultStressForm('rate'), ceiling: '50' }).model, 'open');
  assert.equal(stressProfile(form({ from: '200' })), null);
  assert.equal(stressProfile(form({ ceiling: '' })), null);
  assert.equal(stressProfile(form({ windowMin: 'x' })), null);
});

test('breakpoint wording comes from the structured fields', () => {
  assert.equal(breakpointLevel({ level: 119.6 }), 120);
  assert.equal(breakpointLevel({ level: 0.4 }), 0);
  assert.equal(breakpointUnit({ unit: 'vus' }), 'VU');
  assert.equal(breakpointUnit({ unit: 'its' }), 'it/s');
  assert.equal(generatorCpuPct({ generator_cpu: 0.934 }), 93);
  assert.equal(generatorCpuPct({}), null);

  assert.equal(breakpointReason({ reason: 'errors', error_rate: 0.125 }), 'error rate 12.5%');
  assert.equal(breakpointReason({ reason: 'errors' }), 'error rate');
  assert.equal(
    breakpointReason({ reason: 'latency', breach_p95_ms: 1200, baseline_p95_ms: 80 }),
    'latency (p95 1.20 s; normal 80.0 ms)',
  );
  assert.equal(breakpointReason({ reason: 'latency', breach_p95_ms: 500 }), 'latency (p95 500 ms)');
  assert.equal(breakpointReason({ reason: 'latency' }), 'latency');
  assert.equal(breakpointReason({ reason: 'stalled' }), 'no responses came back');
  assert.equal(breakpointReason({ reason: 'dropped' }), 'iterations could not start (max VUs full)');
  assert.equal(breakpointReason({}), '');
});
