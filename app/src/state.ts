import type { Bytes, Entry, OpenVault, VaultData } from '@core';

/** What the unlocked app holds in memory. Everything is null while locked. */
export const S = {
  key: null as CryptoKey | null,
  salt: null as Bytes | null,
  iter: 0,
  vault: null as VaultData | null,
  /** The login shown in the answer card. */
  current: null as Entry | null,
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
