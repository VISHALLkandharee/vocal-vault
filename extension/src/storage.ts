// Everything the extension keeps in Chrome. The names are part of the storage format: existing users have data under them.
import type { Session, VaultBlob } from '@core';

export interface Prefs {
  lock: number;
  listen: boolean;
  lang: string;
  speak?: boolean;
  /** Sites where "Save this login?" was answered with never. */
  neverSave?: string[];
}
export interface SyncState {
  at: number;
  ok: boolean;
  planRequired?: boolean;
  error?: string;
  msg?: string;
  /** The stored vault (its `ct`) that is known to be in the cloud. */
  ct?: string;
}
/** On disk (the vault is encrypted). */
interface Local {
  vault: VaultBlob;
  account: Session;
  /** Id of the account this vault belongs to. */
  owner: string;
  prefs: Partial<Prefs>;
  fail: { n: number; until: number };
  syncState: SyncState;
  notice: string;
  /** Vaults kept aside when the master password changed on another device (core/pending.ts). */
  kept: VaultBlob[];
}
/** In memory only: gone when Chrome closes. */
export interface Unlocked {
  k: string;
  salt: string;
  iter: number;
  last: number;
}
export interface Captured {
  host: string;
  base: string;
  username: string;
  password: string;
  at: number;
}
interface InMemory {
  sess: Unlocked;
  /** The old key after such a change: kept no longer than auto-lock allows, so unlocking right away needs no extra question. */
  held: { k: string; salt: string; last: number };
  caps: Record<number, Captured>;
}

function area<T extends object>(get: () => chrome.storage.StorageArea) {
  return {
    get: async <K extends keyof T & string>(k: K): Promise<T[K] | undefined> => ((await get().get(k)) as Partial<T>)[k],
    set: (values: Partial<T>): Promise<void> => get().set(values),
    remove: (...keys: (keyof T & string)[]): Promise<void> => get().remove(keys),
  };
}
export const store = area<Local>(() => chrome.storage.local);
export const memory = area<InMemory>(() => chrome.storage.session);

/**
 * Every read-then-write of the stored vault goes through this, so the popup, other extension pages and the background
 * worker take turns and never overwrite each other. Not reentrant: don't nest it.
 */
export const withVaultLock = <T>(fn: () => Promise<T>): Promise<T> => navigator.locks.request('vv.store', fn) as Promise<T>;
