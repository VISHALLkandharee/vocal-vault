// Recovery code: a random 160-bit code (32 characters). From it, HKDF derives two unrelated values:
//  - a wrapping key R, which encrypts a copy of the vault key (wk). R itself is also kept encrypted with the vault
//    key (wr), so changing the master password can re-encrypt the copy without needing the code again.
//  - a proof value. The server stores only SHA-256 of it (ver), to check the code during recovery.
// The server never sees the code, R or the vault key, so it still can't open anyone's vault.
import { importAesKey } from './crypto';
import { b64, hex, randomBytes, unb64, utf8 } from './encoding';
import type { Bytes, ServerRecovery, Wrapped } from './types';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U

export function newRecoveryCode(): string {
  let v = 0;
  let n = 0;
  let o = '';
  for (const x of randomBytes(20)) {
    v = (v << 8) | x;
    n += 8;
    while (n >= 5) {
      o += ALPHABET[(v >>> (n - 5)) & 31];
      n -= 5;
      v &= (1 << n) - 1;
    }
  }
  return o.match(/.{4}/g)!.join('-');
}

/** Reads a typed code, forgiving case, spaces and look-alike letters. Returns null if it can't be a code. */
export function parseRecoveryCode(code: string): Bytes | null {
  const s = String(code || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V');
  if (s.length !== 32) return null;
  let v = 0;
  let n = 0;
  const o: number[] = [];
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return null;
    v = (v << 5) | i;
    n += 5;
    if (n >= 8) {
      o.push((v >>> (n - 8)) & 255);
      n -= 8;
      v &= (1 << n) - 1;
    }
  }
  return new Uint8Array(o);
}

export async function recoveryKeys(code: Bytes) {
  const ikm = await crypto.subtle.importKey('raw', code, 'HKDF', false, ['deriveBits']);
  const salt = utf8.encode('vocal-vault-recovery-v1');
  const bits = async (info: string) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(info) }, ikm, 256));
  const wrapRaw = await bits('wrap');
  const proof = hex(await bits('auth'));
  const ver = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(proof))));
  return { wrapRaw, proof, ver };
}

async function wrap(k: CryptoKey, bytes: Bytes): Promise<Wrapped> {
  const iv = randomBytes(12);
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes)) };
}
const unwrap = async (k: CryptoKey, w: Wrapped): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv) }, k, unb64(w.ct)));
const rawKey = async (k: CryptoKey): Promise<Bytes> => new Uint8Array(await crypto.subtle.exportKey('raw', k));

/** A new code for this vault key. `saltB64` ties the record to the key it protects. */
export async function createRecoveryFor(key: CryptoKey, saltB64: string): Promise<{ code: string; rec: ServerRecovery }> {
  const code = newRecoveryCode();
  const { wrapRaw, ver } = await recoveryKeys(parseRecoveryCode(code)!);
  const R = await importAesKey(wrapRaw);
  return { code, rec: { salt: saltB64, wk: await wrap(R, await rawKey(key)), wr: await wrap(key, wrapRaw), ver } };
}

/** The vault key changed: protect the new one with the same recovery code. */
export async function rewrapRecovery<T extends ServerRecovery>(r: T, oldKey: CryptoKey, newKey: CryptoKey, newSaltB64: string): Promise<T> {
  const wrapRaw = await unwrap(oldKey, r.wr);
  const R = await importAesKey(wrapRaw);
  return { ...r, salt: newSaltB64, wk: await wrap(R, await rawKey(newKey)), wr: await wrap(newKey, wrapRaw) };
}

/** Gets the vault key back from a recovery code. Throws if the code doesn't fit. */
export async function unwrapVaultKey(wrapRaw: Bytes, wk: Wrapped): Promise<CryptoKey> {
  return importAesKey(await unwrap(await importAesKey(wrapRaw), wk), true);
}
