import type { Bytes } from './types';

export const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder();
export const fromUtf8 = (buf: ArrayBuffer | Bytes) => utf8Decoder.decode(buf);

export function b64(buf: ArrayBuffer | Bytes): string {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function unb64(s: string): Bytes {
  const b = atob(s);
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}

export const hex = (u: Bytes) => [...u].map((b) => b.toString(16).padStart(2, '0')).join('');

export const randomBytes = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

/** Uniform random integer in [0, n), without modulo bias. */
export function randomInt(n: number): number {
  const limit = Math.floor(4294967296 / n) * n;
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a);
  while (a[0]! >= limit);
  return a[0]! % n;
}

export const uid = (): string => crypto.randomUUID?.() ?? hex(randomBytes(16));
