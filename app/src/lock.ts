// Setup, unlock, auto-lock, and moving between the screens.
import { deriveKey, ITER, b64, lockoutMs, masterTooWeak, MIN_MASTER, newSalt, openWithPassword, type VaultBlob } from '@core';
import { checkScheduledDeletion, syncNow } from './account';
import { $, busy, closeDialogs, onSubmit, text, toast, focusSoon, hide } from './dom';
import { paintMeter } from './entry';
import { clearList, renderAnswer, renderList } from './list';
import { prefs } from './prefs';
import { askForRecoveryOnce, ensureRecovery, keyChanged } from './recovery';
import { clearOpen, getOpen, S, setOpen } from './state';
import { getAccount, KEYS, read, readJson, remove, setRecoveryLocal, storedVault, write, writeJson } from './storage';
import { addKept, dropKept, dropUnlocked, persist, saveUnlocked, touchUnlocked } from './vault';
import { setStatus, stopListening, voiceSupported } from './voice';

const SCREENS = ['scrUnsupported', 'scrSetup', 'scrUnlock', 'scrApp'] as const;
export function show(id: (typeof SCREENS)[number]) {
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  if (id === 'scrUnlock') renderUnlockWho();
}

const PW_CHANGED = 'Your master password was changed on another device. Enter the new one.';
/** Says which account this device's vault belongs to, so it's clear which master password opens it. */
function renderUnlockWho() {
  const email = getAccount()?.email;
  const nobody =
    'Nobody can reset it, not even us, because it’s the only key to your encrypted passwords. You can remove this vault from this device and start over.';
  text(
    'uWho',
    email
      ? `This vault is linked to ${email}. Use that account’s master password.`
      : 'Only your master password is needed here. This vault isn’t linked to an email.',
  );
  text(
    'uForgotTxt',
    email
      ? `${nobody} The copy in ${email} stays in your account, but you’ll still need its master password to open it.`
      : `${nobody} The passwords in it will be lost unless you have a backup file.`,
  );
  $('uForgot').open = false;
  $('uWipeConfirm').value = '';
}

export function lock(message = '') {
  stopListening();
  closeDialogs();
  clearOpen();
  dropUnlocked();
  clearList();
  $('uPw').value = '';
  text('uErr', message);
  show('scrUnlock');
  focusSoon($('uPw'));
}
/** The vault on this device now needs a different master password. */
export function lockForNewPassword() {
  write(KEYS.notice, 'pwchanged');
  lock(PW_CHANGED);
}
export const showUnlock = () => {
  show('scrUnlock');
  if (read(KEYS.notice) === 'pwchanged') text('uErr', PW_CHANGED);
};

export function enterApp(checkRecovery = true) {
  show('scrApp');
  saveUnlocked();
  syncNow();
  if (checkRecovery) setTimeout(ensureRecovery, 600);
  setTimeout(checkScheduledDeletion, 1500);
  renderList();
  settleKept();
  renderAnswer(null);
  setStatus(voiceSupported ? 'Tap and say a key name' : 'Type a key name below', '');
  lastActive = Date.now();
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear the vault when space is low
}

/* ---------- logins kept aside when the master password changed on another device ---------- */
async function settleKept(password?: string) {
  const { left, found, changed } = await addKept(password).catch(() => ({ left: 0, found: false, changed: false })); // locked meanwhile, or storage full: stays kept
  if (!S.vault) return found;
  hide('keptNote', !left);
  if (!found) return false;
  renderList();
  if (changed) toast('Logins that hadn’t synced from this device were added.', 5000);
  return true;
}
onSubmit('fKept', async () => {
  text('keptErr', '');
  await busy($('bKeptAdd'), 'Adding…', async () => {
    if (!(await settleKept($('keptPw').value))) return text('keptErr', 'That isn’t the master password this device used before.');
    $('keptPw').value = '';
  });
});
$('bKeptDrop').onclick = () => {
  const b = $('bKeptDrop');
  if (!b.dataset.armed) {
    b.dataset.armed = '1';
    b.textContent = 'Tap again to delete them for good';
    return;
  }
  dropKept();
  hide('keptNote', true);
};

/* ---------- auto-lock ---------- */
let lastActive = Date.now();
let lastTouch = 0;
for (const type of ['pointerdown', 'keydown', 'input'])
  addEventListener(
    type,
    () => {
      lastActive = Date.now();
      if (!S.vault || lastActive - lastTouch <= 15_000) return;
      lastTouch = lastActive;
      touchUnlocked();
    },
    { passive: true },
  );
const lockIfIdle = () => {
  if (S.vault && Date.now() - lastActive > prefs.lock * 60_000) lock('Locked after inactivity.');
};
setInterval(lockIfIdle, 10_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) lockIfIdle();
});
$('bLock').onclick = () => lock();

/* ---------- unlock ---------- */
export const clearFailures = () => writeJson(KEYS.fail, { n: 0, until: 0 });

onSubmit('fUnlock', async () => {
  const fail = readJson<{ n: number; until: number }>(KEYS.fail) ?? { n: 0, until: 0 };
  const wait = fail.until - Date.now();
  if (wait > 0) return text('uErr', `Too many attempts. Try again in ${Math.ceil(wait / 1000)}s.`);
  await busy($('uBtn'), 'Unlocking…', async () => {
    const pw = $('uPw').value;
    try {
      const v = await openWithPassword(storedVault(), pw);
      setOpen(v);
      clearFailures();
      remove(KEYS.notice);
      if (v.iter < ITER && !getAccount()) await strengthen(pw);
      $('uPw').value = '';
      text('uErr', '');
      enterApp();
    } catch (err) {
      if ((err as Error).message !== 'password')
        return text('uErr', 'Vault data is damaged. Restore from a backup in Settings after erasing, or contact support.');
      const n = fail.n + 1;
      const ms = lockoutMs(n);
      writeJson(KEYS.fail, { n, until: ms ? Date.now() + ms : 0 });
      text('uErr', 'Wrong master password.' + (ms ? ` Wait ${Math.round(ms / 1000)}s before trying again.` : ''));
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
  await keyChanged(before.key, b64(before.salt));
}

/* ---------- first use ---------- */
$('sPw').addEventListener('input', () => paintMeter($('sMeter'), $('sHint'), $('sPw').value));
onSubmit('fSetup', async () => {
  const pw = $('sPw').value;
  if (pw.length < MIN_MASTER) return text('sErr', `Use at least ${MIN_MASTER} characters.`);
  if (masterTooWeak(pw)) return text('sErr', 'Too easy to guess. Add words, numbers or symbols.');
  if (pw !== $('sPw2').value) return text('sErr', 'The two passwords don’t match.');
  if (storedVault()) return location.reload(); // made in another tab meanwhile: never write over it
  await busy($('sBtn'), 'Creating…', async () => {
    try {
      const salt = newSalt();
      setOpen({ key: await deriveKey(pw, salt, ITER), salt, iter: ITER, data: { entries: [], created: Date.now() } });
      await persist(true);
      $('sPw').value = $('sPw2').value = '';
      setRecoveryLocal(null);
      askForRecoveryOnce();
      enterApp();
      toast('Vault created. Add your first account.');
    } catch {
      clearOpen();
      text('sErr', 'Could not save — this browser is blocking storage (private mode?).');
    }
  });
});

$('sImport').addEventListener('change', async () => {
  const file = $('sImport').files?.[0];
  if (!file) return;
  if (storedVault()) return location.reload(); // made in another tab meanwhile: never write over it
  try {
    const { recovery: rc, ...blob } = JSON.parse(await file.text()) as VaultBlob & { recovery?: { salt: string; wk: never; ver: string } };
    if (blob.app !== 'vocal-vault' || !blob.ct) throw new Error('format');
    writeJson(KEYS.vault, blob);
    const usable = rc && rc.salt === blob.salt && rc.wk && rc.ver;
    setRecoveryLocal(usable ? { v: 1, salt: rc.salt, wk: rc.wk, wr: null, ver: rc.ver, at: Date.now(), confirmed: true } : null);
    toast('Backup restored — unlock it with its master password');
    show('scrUnlock');
  } catch {
    text('sErr', 'That file isn’t a Vocal Vault backup.');
  } finally {
    $('sImport').value = ''; // so choosing the same file again counts as a change
  }
});

$('setupSignIn').addEventListener('toggle', () => {
  const on = $('setupSignIn').open;
  for (const id of ['fSetup', 'setupIntro', 'setupRestore'] as const) $(id).classList.toggle('hidden', on);
  text('siSummary', on ? '← Create a new vault instead' : 'I made an account with my email — sign in');
  if (on) focusSoon($('siEmail'));
});
