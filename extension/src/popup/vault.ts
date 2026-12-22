// Saving, locking and syncing from the popup.
import { b64, exportKey, foldIn, importKey, keepAside, merge, openKept, openWithKey, same, seal, type OpenVault, type VaultData } from '@core';
import { send } from '../messages';
import { memory, store, withVaultLock } from '../storage';
import { renderAccount } from './account';
import { $, currentView, setMini, text, toast, view } from './dom';
import { renderLists } from './list';
import { clearOpen, getOpen, S } from './state';
import { stopListening } from './voice';

/** Keeps the unlocked key in memory-only storage, so the popup can close and reopen. */
export async function saveUnlocked() {
  const v = getOpen();
  if (v) await memory.set({ sess: { k: await exportKey(v.key), salt: b64(v.salt), iter: v.iter, last: Date.now() } });
}
let lastTouch = 0;
async function touch() {
  const now = Date.now();
  if (!S.key || now - lastTouch < 15_000) return;
  lastTouch = now;
  const sess = await memory.get('sess');
  if (sess) memory.set({ sess: { ...sess, last: now } });
}
for (const type of ['pointerdown', 'keydown']) addEventListener(type, touch, { passive: true });

/** The open vault, including what was saved from a web page or another window since. */
export async function latest(): Promise<OpenVault | null> {
  const open = getOpen();
  const stored = await store.get('vault');
  const theirs = open && (await openWithKey(stored, open.key).catch(() => null));
  if (theirs && S.key === open.key) S.vault = foldIn(S.vault!, theirs);
  return getOpen();
}

/** After unlocking: adds what was kept aside when the master password changed on another device. */
export async function addKept(password?: string): Promise<{ left: number; found: boolean; changed: boolean }> {
  const open = getOpen();
  const list = (await store.get('kept')) ?? [];
  if (!open || !list.length) return { left: list.length, found: false, changed: false };
  const held = await memory.get('held');
  const keys = [{ key: open.key, salt: b64(open.salt) }, ...(held ? [{ key: await importKey(held.k), salt: held.salt }] : [])];
  const { data, opened } = await openKept(list, keys, password);
  let changed = false;
  if (data && S.key === open.key) {
    changed = !same(merge(S.vault!, data), S.vault!);
    S.vault = foldIn(S.vault!, data);
    await persist();
    const done = new Set(opened.map((b) => b.ct));
    await withVaultLock(async () => store.set({ kept: ((await store.get('kept')) ?? []).filter((b) => !done.has(b.ct)) }));
    await memory.remove('held');
  }
  return { left: ((await store.get('kept')) ?? []).length, found: !!data, changed };
}
export async function dropKept() {
  await store.remove('kept');
  await memory.remove('held');
}

/**
 * Encrypts and saves the vault. Logins saved from a web page, and background sync, write it while this window may be
 * open, so the stored copy is folded in first.
 * rekeyed: the key was just created or changed, so the stored copy can't be opened with it and gets replaced.
 * before: the vault as it was under the previous key, to include what was saved with that key meanwhile.
 */
export async function persist(rekeyed = false, before?: OpenVault) {
  const open = getOpen();
  if (!open) return;
  await withVaultLock(async () => {
    // while waiting for its turn, this window may have been locked (still save the edit) or edited again (save that too)
    const isOpen = () => S.key === open.key;
    let data = isOpen() ? S.vault! : open.data;
    const stored = await store.get('vault');
    if (!rekeyed && !stored && !isOpen()) return; // erased meanwhile
    let theirs: VaultData | null = null;
    if (!rekeyed && stored) {
      try {
        theirs = await openWithKey(stored, open.key);
      } catch {
        await store.set({ kept: await keepAside((await store.get('kept')) ?? [], { ...open, data }) });
        await memory.set({ held: { k: await exportKey(open.key), salt: b64(open.salt), last: Date.now() } });
        await lock();
        toast('Your master password was changed on another device. Unlock with the new one.', 5000);
        throw new Error('vault_changed');
      }
    } else if (rekeyed && before) {
      theirs = await openWithKey(stored, before.key).catch(() => null);
    }
    if (isOpen()) data = S.vault!;
    if (theirs) data = foldIn(data, theirs);
    if (isOpen()) S.vault = data;
    data.updated = Date.now();
    await store.set({ vault: await seal(open.key, open.salt, open.iter, data) });
  });
  requestSync();
}

const PW_CHANGED = 'Your master password was changed on another device. Enter the new one.';
export async function lock() {
  stopListening();
  clearOpen();
  setMini(false);
  await memory.remove('sess');
  for (const id of ['list', 'siteList', 'answer'] as const) $(id).innerHTML = '';
  $('uPw').value = '';
  text('uErr', '');
  view('vUnlock');
}
export async function showUnlock() {
  view('vUnlock');
  if ((await store.get('notice')) === 'pwchanged') text('uErr', PW_CHANGED);
}

/** Asks the background worker to sync, then shows what changed. */
export async function requestSync() {
  if (!(await store.get('account'))) return null;
  const r = await send({ type: 'sync' }).catch(() => undefined);
  if (r?.changed && S.key) await reload();
  if (r?.pwChanged) {
    await lock();
    text('uErr', PW_CHANGED);
  }
  if (currentView() === 'vSettings') renderAccount();
  return r ?? null;
}
async function reload() {
  if (!['vMain', 'vSettings'].includes(currentView() ?? '')) return; // never swap data under an open editor
  try {
    S.vault = await openWithKey(await store.get('vault'), S.key!);
    renderLists();
  } catch {
    /* locked or changed meanwhile */
  }
}
