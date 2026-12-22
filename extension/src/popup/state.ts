import type { Bytes, Entry, OpenVault, VaultData } from '@core';
import type { Prefs } from '../storage';

export const LANGS = ['en-US', 'en-GB', 'en-IN', 'ur-PK', 'hi-IN', 'ar-SA', 'es-ES', 'fr-FR', 'de-DE'];
const spoken = navigator.language || '';

/** What the popup holds in memory. The vault fields are null while locked. */
export const S = {
  key: null as CryptoKey | null,
  salt: null as Bytes | null,
  iter: 0,
  vault: null as VaultData | null,
  current: null as Entry | null,
  /** The website the popup was opened on. */
  site: null as { id: number; url: URL } | null,
  prefs: {
    lock: 15,
    listen: true,
    lang: LANGS.find((l) => l === spoken) ?? LANGS.find((l) => l.slice(0, 2) === spoken.slice(0, 2)) ?? 'en-US',
  } as Prefs,
};

export function setOpen(v: OpenVault) {
  S.key = v.key;
  S.salt = v.salt;
  S.iter = v.iter;
  S.vault = v.data;
}
export function clearOpen() {
  S.key = S.salt = S.vault = S.current = null;
}
export function getOpen(): OpenVault | null {
  return S.key && S.salt && S.vault ? { key: S.key, salt: S.salt, iter: S.iter, data: S.vault } : null;
}
