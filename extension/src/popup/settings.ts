// Settings: preferences, master password, backups, erasing.
import {
  b64, changeAccountPassword, cloud, codeOf, deriveKey, errMsg, foldIn, ITER, masterTooWeak, newSalt, openWithPassword,
  rewrapRecovery, today, type OpenVault, type Session, type VaultBlob,
} from '@core'; // prettier-ignore
import { store, type Prefs } from '../storage';
import { freshAccount, renderAccount, resetSignOut, wipe } from './account';
import { $, busy, isTab, onSubmit, openTab, text, toast, view } from './dom';
import { renderLists } from './list';
import { getOpen, S, setOpen } from './state';
import { persist, saveUnlocked } from './vault';
import { say } from './voice';

export function openSettings(showBackup = false) {
  chrome.permissions.contains(HTTPS_SITES).then((v) => ($('pSave').checked = v));
  $('pListen').checked = S.prefs.listen;
  $('pSpeak').checked = S.prefs.speak !== false;
  $('pLock').value = String(S.prefs.lock);
  $('pLang').value = S.prefs.lang;
  $('importBox').hidden = !isTab;
  $('bImportTab').hidden = isTab;
  for (const id of ['cErr', 'iErr', 'aErr'] as const) text(id, '');
  if (showBackup) $('importBox').closest('details')!.open = true;
  renderAccount();
  view('vSettings');
}
$('bSettings').onclick = () => openSettings();
$('bSetBack').onclick = () => {
  resetSignOut();
  renderLists();
  view('vMain');
};

async function setPref<K extends keyof Prefs>(k: K, v: Prefs[K]) {
  S.prefs[k] = v;
  const saved = await store.get('prefs'); // "never for this site" is added by the background worker
  await store.set({ prefs: { ...S.prefs, neverSave: saved?.neverSave } });
}
$('pListen').onchange = () => setPref('listen', $('pListen').checked);
$('pSpeak').onchange = async () => {
  await setPref('speak', $('pSpeak').checked);
  if (S.prefs.speak) say('Spoken replies are on.');
};
$('pLock').onchange = () => setPref('lock', Number($('pLock').value));
$('pLang').onchange = () => setPref('lang', $('pLang').value);
$('bShortcut').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });

/* ---------- "Offer to save new logins" needs permission to see https pages ---------- */
const HTTPS_SITES = { origins: ['https://*/*'] };
const allowSites = () => chrome.permissions.request(HTTPS_SITES).catch(() => false);
$('pSave').onchange = async () => {
  if ($('pSave').checked) $('pSave').checked = await allowSites();
  else await chrome.permissions.remove(HTTPS_SITES).catch(() => {});
};
$('bCapOn').onclick = async () => {
  if (!(await allowSites())) return;
  $('bCapOn').hidden = true;
  $('capOnDone').hidden = false;
};

/* ---------- change master password ---------- */
/** Keeps the recovery code (made on the website) working after the master password changes here. */
async function keepRecovery(sess: Session, old: OpenVault, next: { key: CryptoKey; salt: string }) {
  const r = await cloud.getRecovery(sess);
  if (r?.salt === b64(old.salt)) await cloud.setRecovery(sess, await rewrapRecovery(r, old.key, next.key, next.salt));
}
onSubmit('fChange', async () => {
  const password = $('cNew').value;
  if (masterTooWeak(password)) return text('cErr', 'New password is too weak (10+ characters, mix it up).');
  if (password !== $('cNew2').value) return text('cErr', 'New passwords don’t match.');
  let onDisk;
  try {
    onDisk = await openWithPassword(await store.get('vault'), $('cOld').value);
  } catch {
    return text('cErr', 'Current master password is wrong.');
  }
  const old = getOpen();
  if (!old) return;
  if (b64(onDisk.salt) === b64(old.salt)) old.data = foldIn(old.data, onDisk.data); // logins saved from a page meanwhile
  const salt = newSalt();
  const next = { key: await deriveKey(password, salt, ITER), salt, iter: ITER };
  let data = old.data;
  const linked = !!(await store.get('account'));
  if (linked) {
    try {
      const sess = (await freshAccount())!;
      data = await changeAccountPassword(sess, old, { ...next, password }, cloud.setPassword);
      await keepRecovery(sess, old, { key: next.key, salt: b64(salt) }).catch(() => {});
    } catch (e) {
      return text(
        'cErr',
        codeOf(e) === 'plan_required' ? 'Sync is paused, so the password can’t be changed on your account. Sign out first, or upgrade.' : errMsg(e),
      );
    }
  }
  setOpen({ ...next, data });
  await persist(true);
  await saveUnlocked();
  for (const id of ['cOld', 'cNew', 'cNew2'] as const) $(id).value = '';
  text('cErr', '');
  toast(linked ? 'Master password changed on all devices' : 'Master password changed — download a fresh backup');
});

/* ---------- backups ---------- */
function pickFile(): Promise<File | null> {
  return new Promise((done) => {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = '.json,application/json';
    i.onchange = () => done(i.files?.[0] ?? null);
    i.click();
  });
}
document.addEventListener('click', async (ev) => {
  if (!(ev.target as Element).closest('[data-import]')) return;
  if (!isTab) return openTab('import');
  if (S.vault) return openSettings(true);
  const file = await pickFile();
  if (!file) return;
  try {
    const { recovery: _, ...blob } = JSON.parse(await file.text()) as VaultBlob & { recovery?: unknown };
    if (blob.app !== 'vocal-vault' || !blob.ct) throw new Error('format');
    await store.set({ vault: blob });
    toast('Backup restored');
    view('vUnlock');
    text('uErr', 'Unlock with the master password this backup was made with.');
  } catch {
    text('sErr', 'That file isn’t a Vocal Vault backup.');
  }
});
$('bExport').onclick = async () => {
  const blob = await store.get('vault');
  if (!blob) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(blob)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `vocal-vault-backup-${today()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Backup downloaded');
};
$('bImport').onclick = async () => {
  const file = $('iFile').files?.[0];
  if (!file) return text('iErr', 'Choose a backup file first.');
  await busy($('bImport'), 'Merging…', async () => {
    try {
      const { data } = await openWithPassword(JSON.parse(await file.text()), $('iPw').value);
      if (!S.vault) return;
      let added = 0;
      let updated = 0;
      for (const e of data.entries) {
        const mine = S.vault.entries.find((x) => x.id === e.id);
        if (!mine) {
          S.vault.entries.push(e);
          added++;
        } else if ((e.updated || 0) > (mine.updated || 0)) {
          Object.assign(mine, e);
          updated++;
        }
      }
      await persist();
      renderLists();
      text('iErr', '');
      $('iPw').value = $('iFile').value = '';
      toast(`Merged: ${added} added, ${updated} updated`);
    } catch (err) {
      text('iErr', (err as Error).message === 'password' ? 'Wrong password for that backup.' : 'That file isn’t a valid Vocal Vault backup.');
    }
  });
};

/* ---------- erase ---------- */
$('bWipe').onclick = async () => {
  if ($('wConfirm').value.trim().toUpperCase() !== 'ERASE') return toast('Type ERASE to confirm');
  $('wConfirm').value = '';
  await wipe();
  toast('Vault erased. Nothing is left in this browser.');
};
