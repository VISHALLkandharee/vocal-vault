// First use, unlocking, and opening the main view.
import { cloud, deriveKey, importKey, ITER, lockoutMs, masterTooWeak, MIN_MASTER, newSalt, openWithKey, openWithPassword, unb64 } from '@core';
import { memory, store } from '../storage';
import { $, busy, clearHash, isMini, isTab, onSubmit, setMini, setStatus, text, toast, view } from './dom';
import { paintMeter } from './edit';
import { renderAnswer, renderLists, renderSite, setCompact } from './list';
import { openSettings } from './settings';
import { getOpen, S, setOpen } from './state';
import { addKept, dropKept, persist, requestSync, saveUnlocked, showUnlock } from './vault';
import { listen, micState, voiceSupported } from './voice';

$('sPw').addEventListener('input', () => paintMeter($('sMeter'), $('sHint'), $('sPw').value));
onSubmit('fSetup', async () => {
  const pw = $('sPw').value;
  if (pw.length < MIN_MASTER) return text('sErr', `Use at least ${MIN_MASTER} characters.`);
  if (masterTooWeak(pw)) return text('sErr', 'Too easy to guess. Add words, numbers or symbols.');
  if (pw !== $('sPw2').value) return text('sErr', 'The passwords don’t match.');
  if (await store.get('vault')) return location.reload(); // made in another window meanwhile: never write over it
  await busy($('sBtn'), 'Creating…', async () => {
    try {
      const salt = newSalt();
      setOpen({ key: await deriveKey(pw, salt, ITER), salt, iter: ITER, data: { entries: [], created: Date.now() } });
      await persist(true);
      await saveUnlocked();
      $('sPw').value = $('sPw2').value = '';
      if (isTab) view('vMic');
      else await enterMain();
    } catch {
      text('sErr', 'Could not create the vault.');
    }
  });
});

onSubmit('fUnlock', async () => {
  const fail = (await store.get('fail')) ?? { n: 0, until: 0 };
  const wait = fail.until - Date.now();
  if (wait > 0) return text('uErr', `Too many attempts. Wait ${Math.ceil(wait / 1000)}s.`);
  await busy($('uBtn'), 'Unlocking…', async () => {
    const pw = $('uPw').value;
    try {
      setOpen(await openWithPassword(await store.get('vault'), pw));
      if (S.iter < ITER && !(await store.get('account'))) await strengthen(pw);
      await store.set({ fail: { n: 0, until: 0 } });
      await store.remove('notice');
      await saveUnlocked();
      $('uPw').value = '';
      await enterMain();
    } catch (err) {
      if ((err as Error).message !== 'password') return text('uErr', 'Vault data is damaged. Erase it and restore a backup.');
      const n = fail.n + 1;
      const ms = lockoutMs(n);
      await store.set({ fail: { n, until: ms ? Date.now() + ms : 0 } });
      text('uErr', 'Wrong master password.' + (ms ? ` Wait ${Math.round(ms / 1000)}s.` : ''));
    }
  });
});
/**
 * Vaults made with fewer key-derivation rounds are re-encrypted with today's number. Only without an account:
 * a linked vault shares its key with the other devices, so it changes when the master password does.
 */
async function strengthen(pw: string) {
  const before = getOpen()!;
  const salt = newSalt();
  setOpen({ key: await deriveKey(pw, salt, ITER), salt, iter: ITER, data: S.vault! });
  await persist(true, before);
}

/** Logins kept aside when the master password changed on another device. Returns true if any were added. */
async function settleKept(password?: string) {
  const { left, found, changed } = await addKept(password).catch(() => ({ left: 0, found: false, changed: false })); // stays kept
  $('fKept').hidden = !left;
  if (!found || !S.vault) return false;
  renderLists();
  if (changed) toast('Logins that hadn’t synced from this browser were added.', 5000);
  return true;
}
onSubmit('fKept', async () => {
  text('keptErr', '');
  await busy($('bKeptAdd'), 'Adding…', async () => {
    if (!(await settleKept($('keptPw').value))) return text('keptErr', 'That isn’t the master password this browser used before.');
    $('keptPw').value = '';
  });
});
$('bKeptDrop').onclick = async () => {
  const b = $('bKeptDrop');
  if (!b.dataset.armed) {
    b.dataset.armed = '1';
    b.textContent = 'Tap again to delete';
    return;
  }
  await dropKept();
  $('fKept').hidden = true;
};

export async function enterMain() {
  await settleKept();
  if (!S.vault) return showUnlock();
  const hasEntries = S.vault.entries.length > 0 && $('fKept').hidden; // a question is waiting: show the full popup
  setMini(!isTab && S.prefs.listen && voiceSupported && hasEntries && !location.hash); // straight into the pill, no flash
  renderSite();
  renderLists();
  renderAnswer(null);
  setStatus(isMini() ? 'Listening…' : 'Say a key name', '');
  setCompact(true);
  view('vMain');
  if (isTab && location.hash === '#mic') return view('vMic');
  if (isTab && location.hash === '#import') {
    clearHash();
    return openSettings(true);
  }
  requestSync();
  const mic = await micState();
  $('bMicEnable').hidden = mic === 'granted' || !voiceSupported;
  if (mic !== 'granted') {
    setMini(false);
    setStatus(voiceSupported ? 'Enable the microphone to talk' : 'Type a key name below');
  } else if (S.prefs.listen && !isTab && hasEntries && voiceSupported) {
    setMini(true);
    listen();
  }
}

export async function boot() {
  if (isTab) document.body.classList.add('tab');
  text('ver', 'v' + chrome.runtime.getManifest().version);
  Object.assign(S.prefs, await store.get('prefs'));
  if (!isTab) {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (t?.id !== undefined && t.url && /^https?:/.test(t.url)) S.site = { id: t.id, url: new URL(t.url) };
  }
  const account = await store.get('account');
  if (account && !(await store.get('owner'))) {
    const owner = cloud.uidOf(account); // linked before owners were recorded
    if (owner) await store.set({ owner });
  }
  const blob = await store.get('vault');
  if (!blob) {
    $('welcomeLead').hidden = location.hash !== '#welcome';
    return view('vSetup');
  }
  const sess = await memory.get('sess');
  if (sess && Date.now() - sess.last < S.prefs.lock * 60_000) {
    try {
      const key = await importKey(sess.k);
      setOpen({ key, salt: unb64(sess.salt), iter: sess.iter, data: await openWithKey(blob, key) });
      await saveUnlocked();
      return await enterMain();
    } catch {
      /* the vault changed: unlock again */
    }
  }
  await memory.remove('sess');
  await showUnlock();
}
