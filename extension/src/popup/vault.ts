// Saving, locking and syncing from the popup.
import { b64, exportKey, foldIn, openWithKey, seal } from '@core';
import { send } from '../messages';
import { memory, store } from '../storage';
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

/**
 * Encrypts and saves the vault. Logins saved from a web page, and background sync, write it while this window may be
 * open, so the stored copy is folded in first.
 * rekeyed: the key was just created or changed, so the stored copy can't be opened with it and gets replaced.
 */
export async function persist(rekeyed = false) {
  const open = getOpen();
  if (!open) return;
  if (!rekeyed) {
    const stored = await store.get('vault');
    if (stored) {
      let theirs;
      try {
        theirs = await openWithKey(stored, open.key);
      } catch {
        await lock();
        toast('Your master password was changed on another device. Unlock with the new one.', 5000);
        throw new Error('vault_changed');
      }
      S.vault = open.data = foldIn(open.data, theirs);
    }
  }
  open.data.updated = Date.now();
  await store.set({ vault: await seal(open.key, open.salt, open.iter, open.data) });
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
