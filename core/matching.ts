// Voice matching: turns what the speech service heard into the saved account the person meant.
import { matchesSite } from './sites';
import type { Entry } from './types';

const NUM: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
}; // prettier-ignore

/** Filler words that never name an account. */
const STOP = new Set(
  (
    'a an the my me i im please hey hi ok okay give show tell get find what whats is are for of to password passwords passcode ' +
    'pass pin key account accounts login log in open copy fetch bring need want can you could would read say do mine this that number code'
  ).split(' '),
);
/** Filler in a command ("sign into gmail", "fill insta"), but still usable as a voice key when nothing else is said. */
const SOFT_STOP = new Set(['sign', 'into', 'fill']);

export function norm(s: unknown): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (Object.hasOwn(NUM, w) ? NUM[w] : w))
    .join(' ');
}

/** The words that matter in a phrase. */
export function core(s: string): string[] {
  const words = norm(s)
    .split(' ')
    .filter((t) => t && !STOP.has(t));
  const hard = words.filter((t) => !SOFT_STOP.has(t));
  return hard.length ? hard : words;
}

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let p = Array.from({ length: n + 1 }, (_, i) => i);
  let c = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    c[0] = i;
    for (let j = 1; j <= n; j++) c[j] = Math.min(p[j]! + 1, c[j - 1]! + 1, p[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    [p, c] = [c, p];
  }
  return p[n]!;
}

const sim = (a: string, b: string) => (!a || !b ? 0 : a === b ? 1 : 1 - lev(a, b) / Math.max(a.length, b.length));
const namesOf = (e: Entry) => [e.keyName, ...(e.aliases || []), e.service].map(norm).filter(Boolean);

/** 0 to 1: how well a spoken phrase names this account. */
export function score(query: string, e: Entry): number {
  const full = ' ' + norm(query) + ' ';
  const qt = core(query);
  const qc = qt.join(' ');
  if (!qc) return 0;
  let best = 0;
  for (const n of namesOf(e)) {
    let s = Math.max(sim(qc, n), sim(qc.replace(/ /g, ''), n.replace(/ /g, '')));
    if (n.length >= 3 && full.includes(' ' + n + ' ')) s = Math.max(s, 0.96);
    const nt = n.split(' ');
    let hit = 0;
    for (const t of nt) hit += Math.max(0, ...qt.map((u) => sim(t, u)));
    let covered = 0;
    for (const u of qt) covered += Math.max(0, ...nt.map((t) => sim(t, u)));
    covered /= qt.length;
    if (covered >= 0.9) s = Math.max(s, 0.75 + 0.2 * Math.min(1, qt.length / nt.length)); // "gmail" -> "gmail work"
    best = Math.max(best, s, (hit / nt.length) * 0.92);
  }
  return best;
}

export interface Match {
  e: Entry;
  s: number;
}

/** Best matches first. `alts` are the speech service's alternative transcripts; accounts linked to `host` win ties. */
export function rank(entries: Entry[], alts: string[], host?: string | null): Match[] {
  const out = entries.map((e) => ({ e, s: Math.max(0, ...alts.map((q) => score(q, e))) }));
  if (host) for (const x of out) if (x.s >= 0.6 && matchesSite(x.e, host)) x.s += 0.05;
  return out.filter((x) => x.s >= 0.6).sort((a, b) => b.s - a.s);
}

export type Intent = { type: 'lock' } | { type: 'add'; name: string } | { type: 'get' };

/** `entries`: an account called "New York Times" is asked for by name, not added. */
export function intent(text: string, entries: Entry[] = []): Intent {
  const n = norm(text);
  if (/^(lock|lock (the )?(app|vault)|close( the)? vault|lock it)$/.test(n)) return { type: 'lock' };
  if (entries.some((e) => namesOf(e).includes(n))) return { type: 'get' };
  const m = n.match(/^(?:add|save|new|create|store|remember)\b(.*)$/);
  if (m) return { type: 'add', name: core(m[1]!.replace(/\bnew\b/g, '')).join(' ') };
  return { type: 'get' };
}

/* ---------- "Did you mean A or B?" ---------- */
const ORDINAL_WORDS = [/\b(first|1st)\b/, /\b(second|2nd)\b/, /\b(third|3rd)\b/];
const ORDINAL_NUMBERS = [/\b(one|1)\b/, /\b(two|2)\b/, /\b(three|3)\b/];

function ordinalPick(text: string, options: Entry[]): Entry | null {
  const t = String(text).toLowerCase();
  for (const set of [ORDINAL_WORDS, ORDINAL_NUMBERS]) {
    const i = set.findIndex((re) => re.test(t));
    if (i >= 0 && options[i]) return options[i]!;
  }
  return null;
}

/** The option an answer picks ("the second one", "work"), or null when it's still unclear. */
export function pickOption(text: string, alts: string[], options: Entry[]): Entry | null {
  const said = [...alts, ...alts.map((q) => q.replace(/\bones?\b/gi, ' '))]; // "the home one" means home, not number 1
  const r = options.map((e) => ({ e, s: Math.max(...said.map((q) => score(q, e))) })).sort((a, b) => b.s - a.s);
  const named = r[0] && (!r[1] || r[0].s - r[1].s > 0.05) ? r[0] : null;
  if (named && named.s >= 0.75) return named.e;
  return ordinalPick(text, options) ?? (named && named.s >= 0.45 ? named.e : null);
}

/** The answer to "Which one?": one of the options, 'new' when it's a different request, or null when it's unclear. */
export function answerTo(options: Entry[], text: string, alts: string[], entries: Entry[]): Entry | 'new' | null {
  const best = rank(entries, alts)[0];
  const other = !!best && !options.some((o) => o.id === best.e.id);
  if (intent(text, entries).type !== 'get' || (other && best.s >= 0.9)) return 'new';
  return pickOption(text, alts, options) ?? (other ? 'new' : null);
}

export const listNames = (es: Entry[]) =>
  es.length === 2
    ? `${es[0]!.service} or ${es[1]!.service}`
    : es
        .slice(0, -1)
        .map((e) => e.service)
        .join(', ') + `, or ${es.at(-1)!.service}`;

/** The account already using one of these voice names, if any. */
export function voiceKeyClash(entries: Entry[], names: string[], exceptId?: string): { name: string; entry: Entry } | null {
  const mine = names.map(norm);
  for (const entry of entries) {
    if (entry.id === exceptId) continue;
    const theirs = [entry.keyName, ...(entry.aliases || [])].map(norm);
    const name = mine.find((n) => theirs.includes(n));
    if (name !== undefined) return { name, entry };
  }
  return null;
}
