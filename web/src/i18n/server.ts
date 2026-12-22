// Turkish display of messages the server sends in English (API errors and
// their details, scenario validation, test-request hints, run warnings and
// error texts). The server keeps sending English; trServer() rewrites a
// message when Turkish is selected and returns it unchanged otherwise, or
// when the table has no entry for it.
//
// The table (../locales/tr/server.ts) maps an English pattern to Turkish.
// A pattern is either the exact message or contains {name} placeholders
// that match any text; the captured text is translated again (so
// "sending failed: {err}" also translates the inner Slack error) and put
// into the Turkish text at the same {name}.
import { serverTr } from '../locales/tr/server.ts';
import { getLang } from './lang.ts';

interface Compiled {
  re: RegExp;
  names: string[];
  out: string;
}

let exact: Map<string, string> | null = null;
let patterns: Compiled[] = [];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compile(): void {
  exact = new Map();
  patterns = [];
  for (const [src, out] of Object.entries(serverTr)) {
    const names: string[] = [];
    const parts = src.split(/\{(\w+)\}/);
    if (parts.length === 1) {
      exact.set(src, out);
      continue;
    }
    let re = '';
    parts.forEach((p, i) => {
      if (i % 2 === 0) re += escapeRe(p);
      else {
        names.push(p);
        re += '([\\s\\S]+?)';
      }
    });
    patterns.push({ re: new RegExp(`^${re}$`), names, out });
  }
  // Longer (more specific) patterns first.
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
}

/** The Turkish form of msg, or null when the table has none. */
export function translateServerMessage(msg: string, depth = 0): string | null {
  if (exact === null) compile();
  const m = msg.trim();
  const hit = exact!.get(m);
  if (hit !== undefined) return hit;
  if (depth > 3) return null;
  for (const p of patterns) {
    const g = p.re.exec(m);
    if (!g) continue;
    let out = p.out;
    p.names.forEach((name, i) => {
      const val = g[i + 1] ?? '';
      out = out.split(`{${name}}`).join(translateServerMessage(val, depth + 1) ?? val);
    });
    return out;
  }
  return null;
}

/** msg in the current UI language: Turkish when selected and known, else as sent. */
export function trServer(msg: string): string {
  if (getLang() !== 'tr' || !msg) return msg;
  return translateServerMessage(msg) ?? msg;
}
