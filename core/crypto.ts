// Vault encryption: AES-256-GCM with a key derived from the master password (PBKDF2-SHA256).
// The blob format is shared by the web app, the extension, backups and the server.
// Existing vaults depend on it, and tests/compat checks it against data made by the pre-2.0 version.
import { b64, fromUtf8, randomBytes, unb64, utf8 } from './encoding';
import type { Bytes, OpenVault, VaultBlob, VaultData } from './types';

export const ITER = 600_000;
const AES = { name: 'AES-GCM', length: 256 };

export const newSalt = () => randomBytes(16);

/** Extractable, so the unlocked key can sit in session storage until auto-lock. */
export async function deriveKey(password: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base, AES, true, ['encrypt', 'decrypt']);
}

export const exportKey = async (k: CryptoKey) => b64(await crypto.subtle.exportKey('raw', k));

export const importAesKey = (raw: Bytes, extractable = false) => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);

export const importKey = (rawB64: string) => importAesKey(unb64(rawB64), true);

export async function seal(key: CryptoKey, salt: Bytes, iter: number, data: VaultData): Promise<VaultBlob> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8.encode(JSON.stringify(data)));
  return { app: 'vocal-vault', v: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

/** Throws Error('format') if this isn't a Vocal Vault blob. */
export function checkBlob(blob: unknown): asserts blob is VaultBlob {
  const b = blob as Partial<VaultBlob> | null | undefined;
  if (!b || b.app !== 'vocal-vault' || !b.salt || !b.iv || !b.ct) throw new Error('format');
}

/** Throws Error('password') when the key doesn't fit, Error('format') when the data isn't a vault. */
export async function openWithKey(blob: unknown, key: CryptoKey): Promise<VaultData> {
  checkBlob(blob);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.ct));
  } catch {
    throw new Error('password');
  }
  const data = JSON.parse(fromUtf8(plain));
  if (!Array.isArray(data.entries)) throw new Error('format');
  return data;
}

export async function openWithPassword(blob: unknown, password: string): Promise<OpenVault> {
  checkBlob(blob);
  const salt = unb64(blob.salt);
  const iter = blob.iter || ITER;
  const key = await deriveKey(password, salt, iter);
  return { key, salt, iter, data: await openWithKey(blob, key) };
}
