// Saving the vault on this device. Three things can write it at the same moment: this tab, a sync round that is just
// finishing, and another open tab. Every write goes through one lock and folds in what the others saved first.
import { b64, exportKey, foldIn, importKey, openWithKey, seal, unb64, type VaultBlob, type VaultData } from '@core';
import { prefs } from './prefs';
import { getOpen, S, setOpen } from './state';
import { KEYS, storedVault, tab, TAB_KEYS, writeJson } from './storage';

let revision = 0; // goes up on every edit, so a save that overlaps an edit notices
let wipes = 0; // goes up when this device is wiped, so a running save or sync can't write old data back
export const wipeCount = () => wipes;
export const markWiped = () => ++wipes;

let queue: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request('vv.store', fn) as Promise<T>; // shared by all tabs
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

let afterSave: () => void = () => {};
let onKeyChangedElsewhere: () => void = () => {};
export function wireVault(h: { afterSave: () => void; onKeyChangedElsewhere: () => void }) {
  ({ afterSave, onKeyChangedElsewhere } = h);
}

/**
 * Encrypts and saves the vault in memory.
 * rekeyed: the key was just created or changed, so what's on disk can't be opened with it and gets replaced.
 */
export async function persist(rekeyed = false) {
  const open = getOpen();
  if (!open) return;
  const { key, salt, iter } = open;
  const wipe = wipes;
  open.data.updated = Date.now();
  revision++;
  await withLock(async () => {
    for (;;) {
      const rev = revision;
      let data = S.key === key ? S.vault! : open.data; // locked while waiting: still save the edit
      const stored = rekeyed ? null : storedVault();
      if (stored && stored.salt !== b64(salt)) {
        onKeyChangedElsewhere();
        throw new Error('vault_changed');
      }
      if (stored) {
        const other = await openWithKey(stored, key).catch(() => null); // unreadable copy: replace it with ours
        data = S.key === key ? S.vault! : data;
        if (other) {
          const folded = foldIn(data, other);
          if (S.key === key) S.vault = folded;
          data = folded;
        }
      }
      const blob = await seal(key, salt, iter, data);
      if (wipe !== wipes) return;
      if (rev !== revision && S.key === key) continue; // edited meanwhile: seal again
      writeJson(KEYS.vault, blob);
      return;
    }
  });
  saveUnlocked();
  afterSave();
}

/** Remembers where things stood when a sync round started. */
export const syncStart = () => ({ revision, wipe: wipes, ct: storedVault()?.ct });

/** Stores the result of a sync round without losing edits made while it was talking to the server. Returns true if there were any. */
export function saveSynced(start: ReturnType<typeof syncStart>, key: CryptoKey, synced: VaultBlob, merged: VaultData): Promise<boolean> {
  return withLock(async () => {
    const salt = unb64(synced.salt);
    for (;;) {
      if (start.wipe !== wipes) return false;
      const unlocked = S.key === key;
      const stored = storedVault();
      if (revision === start.revision && stored?.ct === start.ct) {
        writeJson(KEYS.vault, synced);
        if (unlocked) S.vault = foldIn(S.vault!, merged);
        return false;
      }
      if (stored && stored.salt !== synced.salt) return false; // password changed meanwhile: that copy wins
      const rev = revision;
      const other = stored && (await openWithKey(stored, key).catch(() => null));
      let data = other ? foldIn(other, merged) : merged;
      if (S.key === key) data = S.vault = foldIn(S.vault!, data);
      const blob = await seal(key, salt, synced.iter, data);
      if (rev !== revision || start.wipe !== wipes) continue;
      writeJson(KEYS.vault, blob);
      return true;
    }
  });
}

/* ---------- staying unlocked across a reload: this tab only, and only until auto-lock ---------- */
interface Unlocked {
  k: string;
  salt: string;
  iter: number;
  last: number;
}
const readUnlocked = (): Unlocked | null => {
  try {
    return JSON.parse(tab.get(TAB_KEYS.unlocked)!) as Unlocked | null;
  } catch {
    return null;
  }
};
export async function saveUnlocked() {
  const open = getOpen();
  if (!open) return;
  const k = await exportKey(open.key);
  if (S.key !== open.key) return; // locked while exporting
  tab.set(TAB_KEYS.unlocked, JSON.stringify({ k, salt: b64(open.salt), iter: open.iter, last: Date.now() } satisfies Unlocked));
}
export function touchUnlocked() {
  const s = readUnlocked();
  if (s) tab.set(TAB_KEYS.unlocked, JSON.stringify({ ...s, last: Date.now() }));
}
export const dropUnlocked = () => tab.remove(TAB_KEYS.unlocked);

/** Reopens the vault after a reload if auto-lock hasn't run out. */
export async function reopen(): Promise<boolean> {
  const s = readUnlocked();
  if (!s || Date.now() - s.last >= prefs.lock * 60_000) return false;
  try {
    const key = await importKey(s.k);
    setOpen({ key, salt: unb64(s.salt), iter: s.iter, data: await openWithKey(storedVault(), key) });
    return true;
  } catch {
    return false;
  }
}
