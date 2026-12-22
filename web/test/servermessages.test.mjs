// Tests for the Turkish table of server messages (src/locales/tr/server.ts)
// and its matcher (src/i18n/server.ts).
//
// Part 1 scans the Go sources for the English messages the server can send
// to the UI and checks that every one has a Turkish entry. Part 2 tests the
// matcher itself (exact match, placeholders, recursion, unknown, English).
//
// EXTRACTION (a small Go tokenizer, no Go toolchain needed). A message is
// taken from these forms in the files under internal/ listed in SCAN:
//   badRequest(fmt, ...)                      errors.New("...")
//   fmt.Errorf(fmt, ...)                      status.Error(code, "...")
//   writeError(w, status, msg, details...)    s.audit(r, action, target, detail)
//   append(<list>, "...")                     only for lists named problems/details/warnings/...
//                                             and for any "field: message" text
//   Details: []string{"..."}                  Key: "..." fields (msg, Message, Error, Label, Assertion, ...)
//   msg / Message / Error / DataNote / Notes  =, :=, += assignments
//   const WarnXxx = "..."                     return "..." / return fmt.Sprintf(...)  (files with `returns`)
//   add(path, fmt, ...) / add(fmt, ...)       (files with `pathAdd` / `fmtAdd`)
// An expression may be a literal, "a" + expr + "b", or fmt.Sprintf(lit, ...).
// Format verbs (%s %d %q %v %w %.1f ...) and every non-literal operand become
// a hole. Each hole is replaced by a sample value (3, 1.5, "sample", sample)
// and the resulting text must translate (not null). Messages that are not
// worth translating are on IGNORE, each with a reason. Messages with optional
// fragments, or that are extended later (msg += "..."), get explicit samples
// in SAMPLES.
//
// DUMP_SERVER_MESSAGES=1 node --test test/servermessages.test.mjs prints
// every extracted message with ok / MISS / IGN.
//
// Not covered by the scan (add by hand when you see them): messages built in
// several statements that no rule above sees, text that comes from other
// systems (Go runtime / net / TLS errors, yaml parser, AWS SDK, Slack API
// codes; the frequent ones have entries at the end of the table but are not
// checked here), joined detail lists ("a; b"), and packages that never reach
// the web UI (cmd/, store, mcpserver, provision, draft, apiclient, pb).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { translateServerMessage, trServer } from '../src/i18n/server.ts';
import { serverTr } from '../src/locales/tr/server.ts';
import { getLang } from '../src/i18n/lang.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---------------------------------------------------------------------------
// Scan configuration

/** Directories (under internal/) whose non-test .go files are scanned. */
const SCAN = [
  'api',
  'scenario',
  'trial',
  'runner',
  'cluster',
  'regression',
  'metrics',
  'suite',
  'scheduler',
  'notify',
  'allowlist',
  'appconfig',
  'report',
  'secret',
  'data',
  'engine',
  'protocol',
  'environ',
];

/** Extra rules per file (path relative to internal/). */
const FILE_RULES = {
  'api/notifications.go': { returns: true },
  'api/password.go': { appendTargets: ['p'] },
  'notify/notify.go': { returns: true },
  'notify/slackapp.go': { returns: true },
  'protocol/httpx/httpx.go': { returns: true },
  'runner/manager.go': { returns: true },
  'suite/suite.go': { returns: true },
  'scheduler/spec.go': { returns: true, fmtAdd: true },
  'scheduler/override.go': { fmtAdd: true },
  'environ/environ.go': { fmtAdd: true },
  'scenario/load.go': { pathAdd: true },
  'scenario/auth.go': { pathAdd: true },
  'scenario/vars.go': { assignKeys: ['src', 'who'] },
  'cluster/run.go': { appendTargets: ['w'] },
};

/**
 * Messages that never reach a user, or are not translated on purpose. Each
 * rule is [regexp over the template as printed in the failure list (⟨%s⟩ is
 * a hole), reason].
 */
const IGNORE = [
  [/^metrics: (encode|decode|unsupported snapshot)/, 'worker-to-master metric snapshot (de)serialisation; an internal failure, never caused by user input'],
  [/^(httpx|wsx|executor): nil scenario$/, 'programmer-error guard; the scenario is validated before any executor is built'],
  [/^engine: unknown load model /, 'the scenario validator rejects unknown load models before a run starts'],
  [/^cluster: (first message must be a Hello|stream ended|invalid or missing worker token|run id is required|invalid partition|master address is required)/, 'worker-to-master gRPC protocol and worker start-up errors; they appear in worker logs, not in the UI'],
  [/^secret: /, 'key configuration errors; the API reports them as "stored secrets are encrypted, but … is missing or wrong"'],
  [/^unknown_error$/, 'fallback Slack error code, shown as a code'],
  [/^status ⟨%d⟩$/, 'bare "status 503" text; a pattern for it would match every message that starts with "status "'],
  [/^data: unknown mode /, 'the scenario validator rejects unknown data modes before a run starts'],
  [/^(error|report): /, 'text of the Slack notification itself (notify/message.go), which is sent to Slack, not shown in the UI'],
  [/^(Stage|Dev \(dev\)|Prod)$/, 'display names of the built-in environments; proper names that stay as they are'],
  [/^stored ⟨%s⟩: /, 'start-up warning about a stored setting; written to the server log only'],
];

/**
 * Explicit samples for templates whose holes are optional text or whose
 * message is later extended with a fragment (msg += "..."). Keyed by the
 * template as printed in the failure list; each sample must translate.
 */
const FOLLOWED = "The request was redirected (301) to https://example.com/a and GoLoad followed it";
const CHAIN = "; the step's latency covers the whole chain.";
const SAMPLES = {
  '⟨%s⟩: timeout after ⟨%s⟩: ⟨%w⟩': [
    'send: timeout after 10s: Get "https://x.example": context deadline exceeded',
    'read body: timeout after 10s: unexpected EOF',
  ],
  // CheckVars issues are always shown as "path: message" (VarIssue.String).
  '{{⟨%s⟩}} is extracted by ⟨%s⟩; only extracts of earlier steps are available, so it would be sent literally': [
    'steps[0].headers.X-Id: {{token}} is extracted by this step; only extracts of earlier steps are available, so it would be sent literally',
    'steps[0].path: {{token}} is extracted by steps[2] (next), which runs later; only extracts of earlier steps are available, so it would be sent literally',
  ],
  '{{⟨%s⟩}} is not defined (⟨%s⟩, no extract in an earlier step, no auth variable); it would be sent literally': [
    'steps[0].headers.X-Id: {{user}} is not defined (no data file, no extract in an earlier step, no auth variable); it would be sent literally',
  ],
  [`The request was redirected (⟨%d⟩) to ⟨%s⟩ and GoLoad followed it⟨%s⟩; the step's latency covers the whole chain.`]: [
    `${FOLLOWED}${CHAIN}`,
    `${FOLLOWED} (2 redirects in total)${CHAIN}`,
    `${FOLLOWED}${CHAIN} Use the final path directly.`,
    `${FOLLOWED} (2 redirects in total)${CHAIN} It points to a login page: the request is probably missing authentication.`,
  ],
  'The first request was answered with a ⟨%d⟩ redirect to the same URL, which GoLoad followed⟨%s⟩.': [
    'The first request was answered with a 302 redirect to the same URL, which GoLoad followed.',
    'The first request was answered with a 302 redirect to the same URL, which GoLoad followed (2 redirects in total).',
  ],
  'The request was redirected (⟨%d⟩) to ⟨%s⟩ and GoLoad followed it⟨%s⟩. Every request of a run would make this extra hop and measure both requests.⟨%s⟩': [
    `${FOLLOWED}. Every request of a run would make this extra hop and measure both requests. It points to a different host and path: check that the URL is right.`,
    `${FOLLOWED} (2 redirects in total). Every request of a run would make this extra hop and measure both requests. The URL moved to https://example.com; use the new URL.`,
  ],
  'The response is a ⟨%d⟩ redirect to ⟨%s⟩. follow_redirects is false for this step, so a run measures this ⟨%d⟩ instead of the page behind it.⟨%s⟩': [
    'The response is a 302 redirect to /a. follow_redirects is false for this step, so a run measures this 302 instead of the page behind it.',
    'The response is a 302 redirect to /a. follow_redirects is false for this step, so a run measures this 302 instead of the page behind it. Use the final path directly.',
  ],
  ' Host ⟨%q⟩ is not on this server\'s allowlist; ask the operator to add it to -allow-targets (GOLOAD_ALLOWED_TARGETS) if you own it or have permission to test it.': [
    'The response is a 302 redirect to https://x.example/a, which GoLoad did not follow: host not in allowlist. Host "x.example" is not on this server\'s allowlist; ask the operator to add it to -allow-targets (GOLOAD_ALLOWED_TARGETS) if you own it or have permission to test it.',
  ],
  'Extract of {{⟨%s⟩}} (⟨%s⟩ ⟨%s⟩) failed: ⟨%s⟩.': [
    'Extract of {{token}} (json access_token) failed: json path access_token not found. Later steps that use it would send it literally.',
    'Extract of {{token}} (json access_token) failed: invalid JSON body: invalid character \'<\'. The response is HTML, not JSON (an error or login page?). Later steps that use it would send it literally.',
  ],
  'The target rate-limits requests (429 Too Many Requests); a load test would mostly measure the rate limiter. Ask for the limit to be raised or for the load generator to be exempted.': [
    'The target rate-limits requests (429 Too Many Requests); a load test would mostly measure the rate limiter. Ask for the limit to be raised or for the load generator to be exempted.',
    'The target rate-limits requests (429 Too Many Requests); a load test would mostly measure the rate limiter. Ask for the limit to be raised or for the load generator to be exempted. Retry-After: 30.',
  ],
  '{{⟨%s⟩}} was sent literally in the ⟨%s⟩: no CSV column, extract of an earlier step or auth variable defines it.': [
    '{{id}} was sent literally in the URL: no CSV column, extract of an earlier step or auth variable defines it.',
    '{{id}} was sent literally in the URL, body: no CSV column, extract of an earlier step or auth variable defines it. The CSV data was not available for this test request (see above).',
  ],
};

// ---------------------------------------------------------------------------
// Go tokenizer

const HOLE = '\u0001';

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2;
      continue;
    }
    if (c === '`') {
      const start = i + 1;
      const startLine = line;
      i = start;
      while (i < n && src[i] !== '`') { if (src[i] === '\n') line++; i++; }
      toks.push({ t: 'str', v: src.slice(start, i), line: startLine });
      i++;
      continue;
    }
    if (c === '"') {
      let v = '';
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] !== '\\') { v += src[i++]; continue; }
        const e = src[i + 1];
        i += 2;
        if (e === 'n') v += '\n';
        else if (e === 't') v += '\t';
        else if (e === 'r') v += '\r';
        else if (e === 'u') { v += String.fromCodePoint(parseInt(src.slice(i, i + 4), 16)); i += 4; }
        else if (e === 'x') { v += String.fromCharCode(parseInt(src.slice(i, i + 2), 16)); i += 2; }
        else v += e; // \" \\ \'
      }
      i++;
      toks.push({ t: 'str', v, line });
      continue;
    }
    if (c === "'") {
      i++;
      while (i < n && src[i] !== "'") { if (src[i] === '\\') i++; i++; }
      i++;
      toks.push({ t: 'rune', v: '', line });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const s = i;
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
      toks.push({ t: 'id', v: src.slice(s, i), line });
      continue;
    }
    if (/[0-9]/.test(c)) {
      const s = i;
      while (i < n && /[0-9A-Za-z_.]/.test(src[i])) i++;
      toks.push({ t: 'num', v: src.slice(s, i), line });
      continue;
    }
    if (c === ':' && src[i + 1] === '=') { toks.push({ t: 'p', v: ':=', line }); i += 2; continue; }
    toks.push({ t: 'p', v: c, line });
    i++;
  }
  return toks;
}

const isP = (t, v) => !!t && t.t === 'p' && t.v === v;
const isId = (t, v) => !!t && t.t === 'id' && t.v === v;

/** Index after the balanced group opened at toks[i] ( '(' '[' '{' ). */
function skipGroup(toks, i) {
  const open = toks[i].v;
  const close = { '(': ')', '[': ']', '{': '}' }[open];
  let d = 0;
  for (; i < toks.length; i++) {
    if (isP(toks[i], open)) d++;
    else if (isP(toks[i], close)) { d--; if (d === 0) return i + 1; }
  }
  return i;
}

/** Start indexes of the top-level arguments of the call whose '(' is toks[i]. */
function callArgs(toks, i) {
  const end = skipGroup(toks, i) - 1;
  const starts = [];
  if (i + 1 >= end) return starts;
  starts.push(i + 1);
  let j = i + 1;
  while (j < end) {
    const t = toks[j];
    if (t.t === 'p' && (t.v === '(' || t.v === '[' || t.v === '{')) { j = skipGroup(toks, j); continue; }
    if (isP(t, ',') && j + 1 < end) starts.push(j + 1);
    j++;
  }
  return starts;
}

/**
 * Parses the expression at toks[i]: literals joined by '+', fmt.Sprintf /
 * fmt.Errorf calls and anything else (a hole). Returns the segments and the
 * index after the expression.
 */
function parseExpr(toks, i, isFormat) {
  const segs = [];
  let j = i;
  for (;;) {
    const t = toks[j];
    if (!t) break;
    if (t.t === 'str') {
      segs.push({ lit: t.v, format: isFormat });
      j++;
    } else if (t.t === 'num') {
      segs.push({ hole: '%d' });
      j++;
    } else if (t.t === 'id' || isP(t, '(') || isP(t, '&') || isP(t, '*')) {
      if (isId(t, 'fmt') && isP(toks[j + 1], '.') && toks[j + 2] && (toks[j + 2].v === 'Sprintf' || toks[j + 2].v === 'Errorf') && isP(toks[j + 3], '(')) {
        const starts = callArgs(toks, j + 3);
        if (starts.length && toks[starts[0]].t === 'str') segs.push(...parseExpr(toks, starts[0], true).segs);
        else segs.push({ hole: '%s' });
        j = skipGroup(toks, j + 3);
      } else {
        if (isP(t, '(')) j = skipGroup(toks, j);
        else {
          j++;
          for (;;) {
            if (isP(toks[j], '.') && toks[j + 1] && toks[j + 1].t === 'id') j += 2;
            else if (isP(toks[j], '(') || isP(toks[j], '[')) j = skipGroup(toks, j);
            else break;
          }
        }
        segs.push({ hole: '%s' });
      }
    } else break;
    if (isP(toks[j], '+')) { j++; continue; }
    break;
  }
  return { segs, end: j };
}

const VERB = /%(?:%|[-+# 0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[a-zA-Z])/g;

function sampleFor(verb) {
  const k = verb[verb.length - 1];
  if (k === 'd') return '3';
  if (k === 'f' || k === 'g') return '1.5';
  if (k === 'q') return '"sample"';
  return 'sample';
}

/** Template (holes marked HOLE verb HOLE), shown form, sample text, letters. */
function render(segs) {
  let text = '';
  for (const s of segs) {
    if (s.hole) text += `${HOLE}${s.hole}${HOLE}`;
    else if (s.format) text += s.lit.replace(VERB, (m) => (m === '%%' ? '%' : `${HOLE}${m}${HOLE}`));
    else text += s.lit;
  }
  const holeRe = new RegExp(`${HOLE}(.*?)${HOLE}`, 'g');
  return {
    template: text.replace(holeRe, '⟨$1⟩'),
    sample: text.replace(holeRe, (_, verb) => sampleFor(verb)),
    letters: text.replace(holeRe, '').replace(/[^A-Za-z]/g, '').length,
    raw: text,
  };
}

// ---------------------------------------------------------------------------
// Extraction

const FIELD_KEYS = new Set(['msg', 'Msg', 'Message', 'LastMessage', 'Hint', 'Detail', 'Error', 'Reason', 'Label', 'Assertion']);
const ASSIGN_KEYS = new Set(['msg', 'Msg', 'Message', 'Error', 'LastMessage', 'DataNote', 'Notes']);
const APPEND_TARGETS = new Set(['problems', 'details', 'Details', 'warnings', 'Warnings', 'warns', 'issues', 'errs', 'det', 'd']);
// "field: message" style details are accepted for any append target.
const FIELD_STYLE = new RegExp(`^(?:[a-z_][\\w.\\[\\]*/]*|${HOLE}[^${HOLE}]*${HOLE}): `);

function extractFile(file, src, cfg = {}) {
  const toks = tokenize(src);
  const out = [];
  const add = (start, isFormat, kind, prefix) => {
    const { segs } = parseExpr(toks, start, isFormat);
    if (!segs.some((s) => s.lit !== undefined)) return;
    if (prefix) segs.unshift(...prefix);
    const r = render(segs);
    if (r.letters < 3) return;
    out.push({ file, line: toks[start].line, kind, template: r.template, sample: r.sample });
  };
  const appendTargets = new Set(cfg.appendTargets || []);
  const assignKeys = new Set(cfg.assignKeys || []);

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'id') continue;
    const call = (k) => isP(toks[i + k], '(');

    if (t.v === 'badRequest' && call(1) && !isId(toks[i - 1], 'func')) {
      const a = callArgs(toks, i + 1);
      if (a.length) add(a[0], true, 'badRequest');
    } else if (t.v === 'errors' && isP(toks[i + 1], '.') && isId(toks[i + 2], 'New') && call(3)) {
      const a = callArgs(toks, i + 3);
      if (a.length) add(a[0], false, 'errors.New');
    } else if (t.v === 'fmt' && isP(toks[i + 1], '.') && isId(toks[i + 2], 'Errorf') && call(3)) {
      const a = callArgs(toks, i + 3);
      if (a.length) add(a[0], true, 'fmt.Errorf');
    } else if (t.v === 'status' && isP(toks[i + 1], '.') && isId(toks[i + 2], 'Error') && call(3)) {
      const a = callArgs(toks, i + 3);
      if (a.length > 1) add(a[1], false, 'status.Error');
    } else if (t.v === 'writeError' && call(1) && !isId(toks[i - 1], 'func')) {
      const a = callArgs(toks, i + 1);
      for (let k = 2; k < a.length; k++) add(a[k], false, k === 2 ? 'writeError' : 'writeError detail');
    } else if ((t.v === 'audit' || t.v === 'auditAs') && call(1) && isP(toks[i - 1], '.')) {
      const a = callArgs(toks, i + 1);
      const k = t.v === 'audit' ? 3 : 4;
      if (a.length > k) add(a[k], false, 'audit detail');
    } else if (t.v === 'append' && call(1)) {
      const a = callArgs(toks, i + 1);
      let last = null;
      for (let k = a[0]; a.length > 1 && k < a[1] - 1; k++) if (toks[k].t === 'id') last = toks[k].v;
      for (let k = 1; k < a.length; k++) {
        const { segs } = parseExpr(toks, a[k], false);
        if (!segs.some((s) => s.lit !== undefined)) continue;
        const raw = render(segs).raw;
        if (APPEND_TARGETS.has(last) || appendTargets.has(last) || FIELD_STYLE.test(raw)) add(a[k], false, `append ${last}`);
      }
    } else if (t.v === 'Details' && isP(toks[i + 1], ':') && isP(toks[i + 2], '[') && isP(toks[i + 3], ']') && isId(toks[i + 4], 'string') && isP(toks[i + 5], '{')) {
      const end = skipGroup(toks, i + 5) - 1;
      let k = i + 6;
      while (k < end) {
        add(k, false, 'Details');
        k = parseExpr(toks, k, false).end;
        if (isP(toks[k], ',')) k++;
        else break;
      }
    } else if (FIELD_KEYS.has(t.v) && isP(toks[i + 1], ':') && !isP(toks[i + 2], ':')) {
      add(i + 2, false, `field ${t.v}`);
    } else if ((ASSIGN_KEYS.has(t.v) || assignKeys.has(t.v)) && (isP(toks[i + 1], '=') || isP(toks[i + 1], ':=') || (isP(toks[i + 1], '+') && isP(toks[i + 2], '=')))) {
      const plus = isP(toks[i + 1], '+');
      let k = i + (plus ? 3 : 2);
      if (isP(toks[k], '=')) continue; // ==
      for (;;) {
        add(k, false, `assign ${t.v}`);
        if (t.v !== 'Error') break;
        const e = parseExpr(toks, k, false).end;
        if (!isP(toks[e], ',')) break;
        k = e + 1;
      }
    } else if (t.v === 'Error' && isP(toks[i + 1], ',')) {
      // a, b.Error, c = x, "text", y   (Error in the middle of the left side)
      let eq = i + 1;
      while (toks[eq] && toks[eq].line === t.line && !isP(toks[eq], '=')) eq++;
      if (isP(toks[eq], '=') && !isP(toks[eq + 1], '=')) {
        let j0 = i;
        while (j0 > 0 && toks[j0 - 1].line === t.line && (toks[j0 - 1].t === 'id' || isP(toks[j0 - 1], '.') || isP(toks[j0 - 1], ','))) j0--;
        let idx = 0;
        for (let k = j0; k < i; k++) if (isP(toks[k], ',')) idx++;
        let k = eq + 1;
        for (let n = 0; ; n++) {
          if (n === idx) { add(k, false, 'assign Error'); break; }
          const e = parseExpr(toks, k, false).end;
          if (!isP(toks[e], ',')) break;
          k = e + 1;
        }
      }
    } else if (/^Warn[A-Z]/.test(t.v) && isP(toks[i + 1], '=') && toks[i + 2] && toks[i + 2].t === 'str') {
      add(i + 2, false, `const ${t.v}`);
    } else if (t.v === 'return' && cfg.returns) {
      const n = toks[i + 1];
      if (n && (n.t === 'str' || (isId(n, 'fmt') && isP(toks[i + 2], '.') && isId(toks[i + 3], 'Sprintf')))) add(i + 1, false, 'return');
    } else if (t.v === 'add' && call(1) && !isP(toks[i - 1], '.')) {
      const a = callArgs(toks, i + 1);
      if (cfg.pathAdd && a.length >= 2 && toks[a[1]].t === 'str') add(a[1], true, 'add(path, msg)', [{ hole: '%s' }, { lit: ': ' }]);
      else if (cfg.fmtAdd && a.length >= 1 && toks[a[0]].t === 'str') add(a[0], true, 'add(msg)');
    }
  }
  return out;
}

function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'pb') walk(p, files); // generated protobuf code
    } else if (e.name.endsWith('.go') && !e.name.endsWith('_test.go')) files.push(p);
  }
  return files;
}

/** Every extracted message, one entry per distinct template. */
function collect() {
  const byTemplate = new Map();
  for (const dir of SCAN) {
    for (const f of walk(path.join(ROOT, 'internal', dir)).sort()) {
      const rel = path.relative(path.join(ROOT, 'internal'), f).split(path.sep).join('/');
      for (const m of extractFile(rel, fs.readFileSync(f, 'utf8'), FILE_RULES[rel])) {
        const cur = byTemplate.get(m.template);
        if (cur) cur.where.push(`${m.file}:${m.line}`);
        else byTemplate.set(m.template, { template: m.template, sample: m.sample, kind: m.kind, where: [`${m.file}:${m.line}`] });
      }
    }
  }
  return [...byTemplate.values()];
}

const ignoreReason = (template) => IGNORE.find(([re]) => re.test(template));

// DUMP_SERVER_MESSAGES=1 node --test test/servermessages.test.mjs
// lists every extracted message (and whether it has an entry) to help
// writing the table.
if (process.env.DUMP_SERVER_MESSAGES) {
  for (const m of collect()) {
    const samples = SAMPLES[m.template] || [m.sample];
    const state = ignoreReason(m.template) ? 'IGN ' : samples.some((x) => translateServerMessage(x) === null) ? 'MISS' : 'ok  ';
    console.log(`${state} ${m.where[0]}\t[${m.kind}]\t${m.template}`);
  }
}

// ---------------------------------------------------------------------------
// Part 1: every Go message has a Turkish entry

test('extractor finds the server messages', () => {
  const all = collect();
  assert.ok(all.length > 250, `only ${all.length} messages found; did the extraction rules break?`);
  for (const must of ['not found', 'invalid scenario', 'the run has not finished yet', 'not enough idle workers']) {
    assert.ok(all.some((m) => m.template === must || m.template.includes(must)), `missing ${must}`);
  }
});

test('every server message in the Go code has a Turkish entry', () => {
  const missing = [];
  for (const m of collect()) {
    if (ignoreReason(m.template)) continue;
    const samples = SAMPLES[m.template] || [m.sample];
    for (const s of samples) {
      if (translateServerMessage(s) === null) {
        missing.push(`${m.where[0]}  [${m.kind}]\n      ${m.template}\n      sample: ${s}`);
        break;
      }
    }
  }
  assert.equal(
    missing.length,
    0,
    `${missing.length} message(s) without a Turkish entry in web/src/locales/tr/server.ts ` +
      `(add an entry, or an IGNORE rule with a reason):\n  ${missing.join('\n  ')}`,
  );
});

test('ignore rules are still needed and have reasons', () => {
  const all = collect();
  for (const [re, reason] of IGNORE) {
    assert.ok(reason && reason.length > 10, `IGNORE ${re} needs a reason`);
    assert.ok(all.some((m) => re.test(m.template)), `IGNORE ${re} matches no message any more; remove it`);
  }
});

test('every SAMPLES key is an extracted template', () => {
  const templates = new Set(collect().map((m) => m.template));
  for (const k of Object.keys(SAMPLES)) assert.ok(templates.has(k), `SAMPLES key not found in Go code: ${k}`);
});

// ---------------------------------------------------------------------------
// The table itself

const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('table entries are well formed', () => {
  const bad = [];
  for (const [en, tr] of Object.entries(serverTr)) {
    if (!tr.trim()) bad.push(`empty Turkish text: ${en}`);
    if (en === tr && !names(en).length) bad.push(`not translated: ${en}`);
    if (en !== en.trim() || tr !== tr.trim()) bad.push(`leading/trailing space (messages are trimmed before lookup): ${JSON.stringify(en)}`);
    const a = names(en).join(',');
    const b = names(tr).join(',');
    if (a !== b) bad.push(`placeholders differ ({${a}} vs {${b}}): ${en}`);
    const fixed = en.replace(/\{\w+\}/g, '').replace(/[^A-Za-z]/g, '');
    // a pattern that starts with a placeholder needs some fixed text, or it matches everything
    if (names(en).length && en.startsWith('{') && fixed.length < 3) bad.push(`pattern has too little fixed text and would match anything: ${en}`);
    if (/[’]/.test(en)) bad.push(`typographic apostrophe in an English key: ${en}`);
  }
  assert.deepEqual(bad, []);
});

test('no entry is shadowed by a more general pattern', () => {
  // The matcher tries longer patterns first, which is not always the more
  // specific one. Each entry, filled with a dummy value, must give its own
  // Turkish text back.
  const bad = [];
  for (const [en, tr] of Object.entries(serverTr)) {
    const sample = en.replace(/\{(\w+)\}/g, (m, name, off) => (en[off - 1] === '{' && en[off + m.length] === '}' ? m : 'zzz'));
    const want = tr.replace(/\{(\w+)\}/g, (m, name, off) => (tr[off - 1] === '{' && tr[off + m.length] === '}' ? m : 'zzz'));
    if (!names(en).length) continue;
    const got = translateServerMessage(sample);
    if (got !== want) bad.push(`${en}\n      got:  ${got}\n      want: ${want}`);
  }
  assert.equal(bad.length, 0, `shadowed entries:\n  ${bad.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// Part 2: matcher behaviour

test('exact match', () => {
  assert.equal(translateServerMessage('not found'), 'bulunamadı');
  assert.equal(translateServerMessage('  not found \n'), 'bulunamadı', 'the message is trimmed');
});

test('placeholders are filled into the Turkish text', () => {
  assert.equal(
    translateServerMessage('not enough idle workers: 4 requested, 2 idle'),
    'yeterli boşta worker yok: 4 istendi, 2 boşta',
  );
  assert.equal(
    translateServerMessage('cluster: not enough idle workers: 4 requested, 2 idle'),
    'yeterli boşta worker yok: 4 istendi, 2 boşta',
  );
});

test('captured text is translated again (recursion)', () => {
  const slack = 'slack: not_in_channel (invite the app to the channel: /invite @app-name)';
  const inner = translateServerMessage(slack);
  assert.ok(inner && inner !== slack, 'the Slack error has its own entry');
  const out = translateServerMessage(`sending failed: ${slack}`);
  assert.equal(out, `gönderim başarısız: ${inner}`);
  assert.ok(!out.includes('invite the app'), out);
});

test('an unknown part inside a known pattern stays as sent', () => {
  assert.equal(
    translateServerMessage('sending failed: some unknown reason'),
    'gönderim başarısız: some unknown reason',
  );
});

test('longer (more specific) patterns win over shorter ones', () => {
  const specific = translateServerMessage('endpoint answered HTTP 502');
  assert.ok(specific && specific.includes('502'), specific);
});

test('the same placeholder text is not re-expanded', () => {
  // a captured value that itself looks like "{err}" must not break the output
  const out = translateServerMessage('sending failed: {err}');
  assert.equal(out, 'gönderim başarısız: {err}');
});

test('unknown messages return null', () => {
  assert.equal(translateServerMessage('this message does not exist anywhere'), null);
  assert.equal(translateServerMessage(''), null);
});

test('English mode returns the message unchanged', () => {
  assert.equal(getLang(), 'en');
  assert.equal(trServer('not found'), 'not found');
  assert.equal(trServer('sending failed: x'), 'sending failed: x');
  assert.equal(trServer(''), '');
});

test('real messages translate end to end', () => {
  const cases = [
    ['target.base_url: must not be empty', 'target.base_url: boş olamaz'],
    ['steps[2].path: must start with "/" or a {{variable}}, got "foo"', 'steps[2].path: "/" veya {{variable}} ile başlamalı, verilen: "foo"'],
    ['load.model: must be "open" or "closed", got "x"', 'load.model: "open" veya "closed" olmalı, verilen: "x"'],
    ['password: 8 to 72 characters', 'password: 8 ile 72 karakter arası'],
    ['invalid scenario', 'geçersiz senaryo'],
    ['sending failed: endpoint answered HTTP 502', 'gönderim başarısız: uç nokta HTTP 502 yanıtı verdi'],
    ['regression check skipped: no baseline run', 'regresyon kontrolü atlandı: referans koşum yok'],
    ['worker w-1 was lost mid-run; generated load was lower than the target from that point', 'w-1 worker’ı koşum sırasında koptu; bu andan sonra üretilen yük hedefin altında kaldı'],
    ['steps[0].headers.X-Id: {{user}} is not defined (no data file, no extract in an earlier step, no auth variable); it would be sent literally',
      'steps[0].headers.X-Id: {{user}} tanımlı değil (veri dosyası yok, önceki bir adımda extract yok, auth değişkeni yok); değişken çözülmeden olduğu gibi gönderilir'],
    ['thresholds: threshold 0: metrics: unknown threshold metric "foo"', 'eşikler: eşik 0: bilinmeyen eşik metriği "foo"'],
  ];
  for (const [en, tr] of cases) assert.equal(translateServerMessage(en), tr, en);
});

test('messages with optional fragments translate with and without them', () => {
  const base = 'The request was redirected (301) to https://example.com/a and GoLoad followed it';
  const chain = "; the step's latency covers the whole chain.";
  for (const total of ['', ' (3 redirects in total)']) {
    for (const advice of ['', ' Use the final path directly.']) {
      const out = translateServerMessage(`${base}${total}${chain}${advice}`);
      assert.ok(out, `no translation: total=${JSON.stringify(total)} advice=${JSON.stringify(advice)}`);
      assert.ok(!out.includes('GoLoad followed it'), out);
      assert.equal(out.includes('Son yolu doğrudan kullanın.'), advice !== '', out);
    }
  }
});

test('go error tails are translated after any prefix', () => {
  const cases = [
    ['dial tcp 10.0.0.1:443: connect: connection refused', 'bağlantı reddedildi'],
    ['Get "https://x.example/a": dial tcp: lookup x.example: no such host', 'host'],
    ['read tcp 10.0.0.1:{port}->10.0.0.2:443: i/o timeout', 'zaman aşımı'],
    ['Get "https://x.example/a": context deadline exceeded', 'zaman aşımı'],
    ['Post "https://x.example/a": EOF', 'EOF'],
  ];
  for (const [en, needle] of cases) {
    const tr = translateServerMessage(en);
    assert.ok(tr, `no translation for: ${en}`);
    assert.ok(tr.includes(needle), `${en} -> ${tr}`);
    assert.ok(tr.includes('x.example') || tr.includes('10.0.0'), `the host/address must be kept: ${tr}`);
  }
});
