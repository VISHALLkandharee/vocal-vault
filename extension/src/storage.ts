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
