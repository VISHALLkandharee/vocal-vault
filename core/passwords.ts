import { randomInt } from './encoding';

export interface Strength {
  /** 0 (empty) to 4 (strong) */
  s: 0 | 1 | 2 | 3 | 4;
  bits: number;
  l: string;
}

export function strength(p: string): Strength {
  if (!p) return { s: 0, l: '', bits: 0 };
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/\d/.test(p)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(p)) pool += 33;
  let bits = p.length * Math.log2(pool || 1);
  if (/(.)\1\1/.test(p)) bits -= 12;
  if (/^(password|qwerty|123456|letmein|admin|welcome|iloveyou)/i.test(p)) bits = Math.min(bits, 15);
  const s = bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
  return { s, bits: Math.max(0, Math.round(bits)), l: ['', 'Weak', 'Fair', 'Good', 'Strong'][s]! };
}

/** The rule for a new master password. */
export const MIN_MASTER = 10;
export const masterTooWeak = (p: string) => p.length < MIN_MASTER || strength(p).s < 2;

/** Random password with at least one character of each kind and no look-alikes (l, I, O, 0, 1). */
export function generate(len = 20): string {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
  const all = sets.join('');
  const out = sets.map((s) => s[randomInt(s.length)]!);
  while (out.length < len) out.push(all[randomInt(all.length)]!);
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out.join('');
}

/** How long to wait after `n` wrong master passwords in a row: none for the first two, then 5s doubling up to 5 min. */
export const lockoutMs = (n: number) => (n >= 3 ? Math.min(300_000, 5000 * 2 ** (n - 3)) : 0);
