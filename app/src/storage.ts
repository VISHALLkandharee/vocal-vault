// Everything this app keeps in the browser. The key names are part of the storage format: existing users have data under them.
import type { ServerRecovery, Session, VaultBlob } from '@core';

export const KEYS = {
  vault: 'vv.vault.v1',
  prefs: 'vv.prefs.v1',
  fail: 'vv.fail.v1',
  account: 'vv.account.v1',
  /** Id of the account this device's vault belongs to. */
  owner: 'vv.owner.v1',
  syncState: 'vv.syncstate.v1',
  notice: 'vv.notice.v1',
  recovery: 'vv.recovery.v1',
  backupAt: 'vv.backup.at',
  noteLater: 'vv.localnote.later',
  /** Vaults kept aside when the master password changed on another device (core/pending.ts). */
  kept: 'vv.kept.v1',
} as const;
/** Kept only until this tab closes. */
export const TAB_KEYS = { unlocked: 'vv.sess.v1', flash: 'vv.flash', recoveryLater: 'vv.reclater', deletionNote: 'vv.delnote' } as const;

type Key = (typeof KEYS)[keyof typeof KEYS];
type TabKey = (typeof TAB_KEYS)[keyof typeof TAB_KEYS];

export function read(k: Key): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
/** Throws if the browser refuses (full or blocked storage), so callers can say the save failed. */
export const write = (k: Key, v: string) => localStorage.setItem(k, v);
export function remove(...keys: Key[]) {
  for (const k of keys)
    try {
      localStorage.removeItem(k);
    } catch {
      /* nothing to remove */
    }
}
export function readJson<T>(k: Key): T | null {
  try {
    return JSON.parse(read(k)!) as T | null;
  } catch {
    return null;
  }
}
export const writeJson = (k: Key, v: unknown) => write(k, JSON.stringify(v));

export const tab = {
  get(k: TabKey): string | null {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: TabKey, v: string) {
    try {
      sessionStorage.setItem(k, v);
    } catch {
      /* best effort */
    }
  },
  remove(k: TabKey) {
    try {
      sessionStorage.removeItem(k);
    } catch {
      /* best effort */
    }
  },
};

/** This device's copy of the recovery record. */
export interface LocalRecovery extends Omit<ServerRecovery, 'wr'> {
  v: 1;
  /** Missing when it came from a backup file. */
  wr: ServerRecovery['wr'] | null;
  at: number;
  /** false until the person says they saved the code. */
  confirmed?: boolean;
  /** Not on the server yet. */
  pending?: boolean;
}

export const storedVault = () => readJson<VaultBlob>(KEYS.vault);
export const getKept = () => readJson<VaultBlob[]>(KEYS.kept) ?? [];
export const setKept = (list: VaultBlob[]) => (list.length ? writeJson(KEYS.kept, list) : remove(KEYS.kept));
export const getAccount = () => readJson<Session>(KEYS.account);
export const setAccount = (a: Session | null) => (a ? writeJson(KEYS.account, a) : remove(KEYS.account));
export const getRecoveryLocal = () => readJson<LocalRecovery>(KEYS.recovery);
export const setRecoveryLocal = (r: LocalRecovery | null) => (r ? writeJson(KEYS.recovery, r) : remove(KEYS.recovery));
