// The settings dialog: preferences, master password, backups, erasing.
import {
  b64, changeAccountPassword, cloud, codeOf, deriveKey, errMsg, foldIn, ITER, masterTooWeak, newSalt, openWithPassword, today,
} from '@core'; // prettier-ignore
import { freshAccount, renderAccount, wipeDevice } from './account';
import { $, busy, download, onSubmit, text, toast } from './dom';
import { entryDirty } from './entry';
import { renderList, renderLocalNote } from './list';
import { prefs, savePrefs } from './prefs';
import { keyChanged, renderRecoveryStatus } from './recovery';
import { getOpen, S, setOpen } from './state';
import { getAccount, getRecoveryLocal, KEYS, storedVault, write } from './storage';
import { persist } from './vault';

$('bSettings').onclick = () => {
  $('pLang').value = prefs.lang;
  if (!$('pLang').value) $('pLang').value = 'en-US';
  $('pLock').value = String(prefs.lock);
  $('pSpeak').checked = prefs.speak;
  $('pRead').checked = prefs.read;
  $('pAuto').checked = prefs.auto;
  for (const id of ['cErr', 'iErr', 'aErr'] as const) text(id, '');
  renderAccount();
  renderRecoveryStatus();
  $('dSet').showModal();
};
$('bSetClose').onclick = $('bSetX').onclick = () => $('dSet').close();

function setPref<K extends keyof typeof prefs>(k: K, v: (typeof prefs)[K]) {
  prefs[k] = v;
  savePrefs();
}
$('pLang').onchange = () => setPref('lang', $('pLang').value);
$('pLock').onchange = () => setPref('lock', Number($('pLock').value));
$('pSpeak').onchange = () => setPref('speak', $('pSpeak').checked);
$('pRead').onchange = () => setPref('read', $('pRead').checked);
$('pAuto').onchange = () => setPref('auto', $('pAuto').checked);

/* ---------- closing dialogs by clicking outside; the account editor keeps unsaved changes safe ---------- */
function nudge(d: HTMLDialogElement) {
  d.classList.remove('shake');
  void d.offsetWidth; // restarts the animation
  d.classList.add('shake');
  text('eErr', 'You have unsaved changes. Save them, or press Cancel to discard.');
}
for (const d of document.querySelectorAll('dialog')) {
  const unsaved = () => d.id === 'dEntry' && entryDirty();
  d.addEventListener('click', (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
    if (unsaved()) return nudge(d);
    if (d.id === 'dKit') return; // the recovery code is shown only once: close it with its own buttons
    d.close();
  });
  d.addEventListener('cancel', (e) => {
    if (!unsaved()) return;
    e.preventDefault();
    nudge(d);
  });
}

/* ---------- change master password ---------- */
onSubmit('fChange', async () => {
  const password = $('cNew').value;
  if (masterTooWeak(password)) return text('cErr', 'New password is too weak (10+ characters, mix it up).');
  if (password !== $('cNew2').value) return text('cErr', 'New passwords don’t match.');
  let onDisk;
  try {
    onDisk = await openWithPassword(storedVault(), $('cOld').value);
  } catch {
    return text('cErr', 'Current master password is wrong.');
  }
  const old = getOpen();
  if (!old) return;
  if (b64(onDisk.salt) === b64(old.salt)) old.data = S.vault = foldIn(old.data, onDisk.data); // logins saved in another tab
  const salt = newSalt();
  const next = { key: await deriveKey(password, salt, ITER), salt, iter: ITER };
  const acc = getAccount();
  let data = old.data;
  if (acc) {
    try {
      data = await changeAccountPassword((await freshAccount())!, old, { ...next, password }, cloud.setPassword);
    } catch (e) {
      return text(
        'cErr',
        codeOf(e) === 'plan_required' ? 'Sync is paused, so the password can’t be changed on your account. Sign out first, or upgrade.' : errMsg(e),
      );
    }
  }
  setOpen({ ...next, data });
  await persist(true);
  await keyChanged(old.key, b64(old.salt));
  for (const id of ['cOld', 'cNew', 'cNew2'] as const) $(id).value = '';
  text('cErr', '');
  toast(acc ? 'Master password changed on all devices' : 'Master password changed. Download a fresh backup.');
});

/* ---------- backups ---------- */
function exportBackup() {
  const blob = storedVault();
  if (!blob) return;
  const r = getRecoveryLocal(); // lets the recovery code open the backup too
  const recovery = r?.salt === blob.salt ? { salt: r.salt, wk: r.wk, ver: r.ver } : undefined;
  download(`vocal-vault-backup-${today()}.json`, JSON.stringify({ ...blob, recovery }), 'application/json');
  write(KEYS.backupAt, String(Date.now()));
  renderLocalNote();
  toast('Backup downloaded');
}
$('bExport').onclick = $('bDelBackup').onclick = $('lnBackup').onclick = exportBackup;
$('lnAccount').onclick = () => {
  $('bSettings').click();
  setTimeout(() => $('aEmail').focus(), 80);
};
$('lnLater').onclick = () => {
  write(KEYS.noteLater, String(Date.now()));
  renderLocalNote();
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
      renderList();
      text('iErr', '');
      $('iPw').value = $('iFile').value = '';
      toast(`Merged: ${added} added, ${updated} updated`);
    } catch (err) {
      text('iErr', (err as Error).message === 'password' ? 'Wrong password for that backup.' : 'That file isn’t a valid Vocal Vault backup.');
    }
  });
};

/* ---------- erase ---------- */
function eraseWith(input: 'uWipeConfirm' | 'wConfirm', button: 'uWipe' | 'bWipe', action: string, done: string) {
  $(button).onclick = async () => {
    if ($(input).value.trim().toUpperCase() !== 'ERASE') {
      toast(`Type ERASE in the box, then tap ${action}.`);
      return $(input).focus();
    }
    $(button).disabled = true;
    await wipeDevice(done);
  };
}
eraseWith('uWipeConfirm', 'uWipe', 'Remove vault', 'The vault was removed from this device. You can create a new one or sign in.');
eraseWith('wConfirm', 'bWipe', 'Erase', 'Vault erased. Nothing is left on this device.');
