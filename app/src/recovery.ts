// Recovery code: making one, keeping it valid, and using it when the master password is forgotten.
import {
  b64, checkBlob, cloud, codeOf, createRecoveryFor, deriveKey, errMsg, isEmail, ITER, masterTooWeak, merge, newSalt,
  openWithKey, parseRecoveryCode, recoveryKeys, rewrapRecovery, seal, connect, today, unwrapVaultKey, type VaultData,
} from '@core'; // prettier-ignore
import { freshAccount, rememberAccount } from './account';
import { $, busy, closeDialogs, download, hide, onSubmit, text, toast } from './dom';
import { clearFailures, enterApp } from './lock';
import { S, setOpen } from './state';
import { getAccount, getRecoveryLocal, KEYS, remove, setAccount, setRecoveryLocal, storedVault, tab, TAB_KEYS, writeJson, type LocalRecovery } from './storage';
import { markWiped, persist } from './vault';

/* ---------- keeping the record ---------- */
/** Sends this device's record to the server; if that fails it's marked and retried after the next sync. */
export async function uploadRecovery(r: LocalRecovery) {
  if (!getAccount() || !r.wr) return;
  const { pending: _, ...rec } = r;
  try {
    await cloud.setRecovery((await freshAccount())!, { ...rec, wr: r.wr });
    if (r.pending) setRecoveryLocal(rec);
  } catch {
    setRecoveryLocal({ ...rec, pending: true });
  }
}
async function saveRecovery(r: LocalRecovery) {
  setRecoveryLocal(r);
  await uploadRecovery(r);
}
const fromServer = (s: NonNullable<Awaited<ReturnType<typeof cloud.getRecovery>>>): LocalRecovery => ({
  v: 1, salt: s.salt, wk: s.wk, wr: s.wr, ver: s.ver, at: Date.parse(s.at) || Date.now(), confirmed: true,
}); // prettier-ignore

/** The vault key changed (new master password, or an older vault strengthened): keep the same recovery code working. */
export async function keyChanged(oldKey: CryptoKey, oldSalt: string) {
  try {
    let r = getRecoveryLocal();
    if (r?.salt !== oldSalt && getAccount()) {
      const s = await cloud.getRecovery((await freshAccount())!).catch(() => null);
      if (s?.salt === oldSalt) r = fromServer(s);
    }
    if (r?.salt === oldSalt && r.wr && S.key && S.salt)
      await saveRecovery({ ...(await rewrapRecovery({ ...r, wr: r.wr }, oldKey, S.key, b64(S.salt))), at: Date.now() });
  } catch {
    /* ensureRecovery offers a new code */
  }
  setTimeout(ensureRecovery, 300);
}

let checking = false;
let firstTime = false;
/** For a brand-new vault the code must be saved before going on. */
export const askForRecoveryOnce = () => (firstTime = true);

/** After unlocking or linking an account: make sure a recovery code exists for the current vault key. */
export async function ensureRecovery() {
  if (!S.key || !S.salt || checking || $('dKit').open) return;
  checking = true;
  try {
    const salt = b64(S.salt);
    const r = getRecoveryLocal();
    const mine = r?.salt === salt;
    if (getAccount()) {
      let s;
      try {
        s = await cloud.getRecovery((await freshAccount())!);
      } catch {
        return; // can't tell: never replace a code that may still be valid
      }
      if (s?.salt === salt) {
        if (!mine || r.ver !== s.ver) setRecoveryLocal(fromServer(s));
        return;
      }
      if (mine && r.wr) {
        await uploadRecovery(r);
        if (r.confirmed !== false) return;
      }
    } else if (mine && r.confirmed !== false) return;
    if (!firstTime && tab.get(TAB_KEYS.recoveryLater)) return;
    await createCode(firstTime);
  } finally {
    checking = firstTime = false;
  }
}

/* ---------- the "save your code" dialog ---------- */
let kitCode = '';
let kitRequired = false;

async function createCode(required: boolean) {
  if (!S.key || !S.salt) return;
  const { code, rec } = await createRecoveryFor(S.key, b64(S.salt));
  await saveRecovery({ v: 1, ...rec, at: Date.now(), confirmed: false });
  if (S.key) showKit(code, required);
}
function showKit(code: string, required: boolean) {
  kitCode = code;
  kitRequired = required;
  text('kitCode', code);
  $('kitOk').checked = false;
  $('kitDone').disabled = true;
  hide('kitLater', required);
  closeDialogs('dKit');
  $('dKit').showModal();
}
function closeKit() {
  kitCode = '';
  text('kitCode', '');
  $('dKit').close();
}
const later = () => tab.set(TAB_KEYS.recoveryLater, '1');

function kitText(code: string) {
  const email = getAccount()?.email;
  return [
    'VOCAL VAULT RECOVERY KIT',
    '',
    `Created: ${new Date().toLocaleString()}`,
    `Vault: ${email || 'the vault in this browser (no account)'}`,
    '',
    'Recovery code:',
    code,
    '',
    'If you forget your master password:',
    `1. Open Vocal Vault (${location.origin}/app/).`,
    email
      ? '2. On the lock screen, or under "I made an account with my email", choose "Forgot your master password?".'
      : '2. On the lock screen, choose "Forgot your master password?".',
    '3. Tap "Use my recovery code", enter the code above and choose a new master password.',
    '',
    'Your passwords stay intact, and you get a new code afterwards.',
    'Keep this file private and separate from your master password. Creating a new code makes this one stop working.',
    email ? '' : '\nWithout an account, this code only works in the browser where your vault is. Keep an encrypted backup too (Settings → Backup & restore).',
  ].join('\n');
}

$('kitOk').onchange = () => ($('kitDone').disabled = !$('kitOk').checked);
$('kitCopy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(kitCode);
    toast('Recovery code copied. Paste it somewhere safe, then clear your clipboard.', 5000);
  } catch {
    toast('Couldn’t copy. Select the code and copy it by hand.');
  }
};
$('kitDl').onclick = () => {
  download(`vocal-vault-recovery-kit-${today()}.txt`, kitText(kitCode), 'text/plain');
  $('kitOk').focus();
};
$('kitDone').onclick = () => {
  const r = getRecoveryLocal();
  if (r) setRecoveryLocal({ ...r, confirmed: true });
  closeKit();
  renderRecoveryStatus();
  toast('Recovery code saved. Keep it safe.');
};
$('kitLater').onclick = () => {
  later();
  closeKit();
};
$('dKit').addEventListener('cancel', (e) => {
  if (kitRequired) e.preventDefault();
  else later();
});

/* ---------- Settings → Recovery code ---------- */
const hasCode = () => {
  const r = getRecoveryLocal();
  return r && S.salt && r.salt === b64(S.salt) ? r : null;
};
export function renderRecoveryStatus() {
  const r = hasCode();
  text(
    'recStatus',
    r
      ? `Set up on ${new Date(r.at).toLocaleDateString()}${r.confirmed === false ? ', but not confirmed as saved' : ''}. If you forget your master password, use it from the lock screen.`
      : 'Not set up yet. Without a recovery code, a forgotten master password means losing this vault.',
  );
  text('bRecNew', r ? 'Create a new recovery code' : 'Create my recovery code');
  delete $('bRecNew').dataset.armed;
}
$('bRecNew').onclick = async () => {
  const b = $('bRecNew');
  if (hasCode() && !b.dataset.armed) {
    b.dataset.armed = '1';
    b.textContent = 'Tap to confirm: old code stops working';
    return;
  }
  b.disabled = true;
  try {
    await createCode(true);
  } catch {
    toast('Couldn’t create a recovery code. Try again.');
  } finally {
    b.disabled = false;
    renderRecoveryStatus();
  }
};

/* ---------- forgot master password ---------- */
let from: 'lock' | 'setup' = 'lock';
const FIELDS = ['rCode', 'rPw', 'rPw2'] as const;
const clearFields = () => FIELDS.forEach((id) => ($(id).value = ''));

function openRecover(where: typeof from) {
  from = where;
  resetStage();
  const email = where === 'lock' ? getAccount()?.email : undefined;
  const local = getRecoveryLocal();
  const blocked = where === 'lock' && !email && (!local || local.salt !== storedVault()?.salt);
  hide('rEmailWrap', where === 'lock');
  $('rEmail').value = where === 'setup' ? $('siEmail').value.trim() : '';
  clearFields();
  text('rErr', '');
  text(
    'rIntro',
    blocked
      ? 'This vault doesn’t have a recovery code, so it can’t be recovered. You can remove it from this device and start over.'
      : email
        ? `Enter the recovery code for ${email} and choose a new master password. Your saved passwords stay as they are, and other devices will need the new password.`
        : 'Enter your recovery code and choose a new master password. Your saved passwords stay as they are.',
  );
  for (const id of [...FIELDS, 'rBtn'] as const) $(id).disabled = blocked;
  $('dRecover').showModal();
  setTimeout(() => (where === 'setup' && !$('rEmail').value ? $('rEmail') : $('rCode')).focus(), 50);
}
$('uRecover').onclick = () => openRecover('lock');
$('siForgot').onclick = () => openRecover('setup');
$('bRecX').onclick = $('bRecCancel').onclick = () => {
  resetStage();
  clearFields();
  $('dRecover').close();
};
$('dRecover').addEventListener('close', () => resetStage());

const RECOVER_ERRORS: Record<string, string> = {
  recovery_failed: 'That recovery code doesn’t match this account. Check it and try again.',
  conflict: 'Your vault changed on another device just now. Tap “Send a new code”, then try again with the new code.',
  email_code_failed: 'That email code is wrong or has expired. Use the newest email, or tap “Send a new code”.',
  stale: 'This recovery code is from before your master password was last changed, so it can’t open the vault now.',
};
class RecoveryError extends Error {
  constructor(readonly code: 'recovery_failed' | 'stale') {
    super(code);
  }
}

/* An account recovery waits here between the recovery code check and the code from the email. */
type Pending = { email: string; keys: CodeKeys; pw: string; data: VaultData; expected: number };
let pending: Pending | null = null;
const LOCKED = ['rEmail', 'rCode', 'rPw', 'rPw2'] as const;

function resetStage() {
  pending = null;
  hide('rEmailCodeWrap', true);
  $('rEmailCode').value = '';
  text('rEmailHint', '');
  LOCKED.forEach((id) => ($(id).readOnly = false));
  text('rBtn', 'Set new master password');
}
function showEmailStage(email: string, sent: boolean) {
  LOCKED.forEach((id) => ($(id).readOnly = true));
  hide('rEmailCodeWrap', false);
  text(
    'rEmailHint',
    sent
      ? `We emailed a code to ${email}. It can take a minute to arrive, so check your spam folder too.`
      : 'We couldn’t send the email just now. Wait a minute, then tap “Send a new code”.',
  );
  text('rBtn', 'Confirm and set new password');
  $('rEmailCode').focus();
}
function finished(newCode: string, account: boolean) {
  clearFailures();
  resetStage();
  clearFields();
  $('dRecover').close();
  enterApp(false);
  showKit(newCode, true);
  toast(account ? 'New master password set. Sign in with it on your other devices.' : 'New master password set.', 6000);
}
const showError = (e: unknown) => text('rErr', RECOVER_ERRORS[codeOf(e) ?? ''] ?? errMsg(e));

onSubmit('fRecover', async () => {
  text('rErr', '');
  if (pending) return confirmEmailCode(pending);
  const code = parseRecoveryCode($('rCode').value);
  const pw = $('rPw').value;
  const email = from === 'setup' ? $('rEmail').value.trim() : (getAccount()?.email ?? '');
  if (from === 'setup' && !isEmail(email)) return text('rErr', 'Enter your account email.');
  if (!code) return text('rErr', 'That doesn’t look like a recovery code. It has 32 letters and numbers, like XXXX-XXXX-….');
  if (masterTooWeak(pw)) return text('rErr', 'Choose a stronger new master password (10+ characters, mix it up).');
  if (pw !== $('rPw2').value) return text('rErr', 'The new passwords don’t match.');
  let sent: boolean | null = null;
  await busy($('rBtn'), 'Checking code…', async () => {
    try {
      const keys = await recoveryKeys(code);
      if (email) {
        const emailed = await startAccount(email, keys, pw);
        if (emailed === undefined) finished(await completeAccount(pending!, ''), true);
        else sent = emailed;
      } else finished(await recoverLocal(keys, pw), false);
    } catch (e) {
      showError(e);
    }
  });
  if (sent !== null && pending) showEmailStage(email, sent);
});

async function confirmEmailCode(p: Pending) {
  const token = $('rEmailCode').value.replace(/\s/g, '');
  if (!/^[0-9]{6,10}$/.test(token)) return text('rErr', 'Enter the code from the email.');
  await busy($('rBtn'), 'Saving…', async () => {
    try {
      finished(await completeAccount(p, token), true);
    } catch (e) {
      showError(e);
    }
  });
}
$('rResend').onclick = async () => {
  const p = pending;
  if (!p) return;
  text('rErr', '');
  let sent = false;
  await busy($('rResend'), 'Sending…', async () => {
    try {
      sent = !!(await startAccount(p.email, p.keys, p.pw));
    } catch (e) {
      showError(e);
    }
  });
  if (pending) showEmailStage(p.email, sent);
};

type CodeKeys = Awaited<ReturnType<typeof recoveryKeys>>;
const unwrapKey = (k: CodeKeys, wk: LocalRecovery['wk']) =>
  unwrapVaultKey(k.wrapRaw, wk).catch(() => {
    throw new RecoveryError('recovery_failed');
  });

/**
 * Account vault, step 1: the server checks the recovery code and emails a one-time code to the account.
 * Returns whether the email went out, or undefined when the server doesn't use email codes yet.
 */
async function startAccount(email: string, keys: CodeKeys, pw: string): Promise<boolean | undefined> {
  const remote = await cloud.recoverBegin(email, keys.proof);
  const oldKey = await unwrapKey(keys, remote.wk);
  let data: VaultData | null = remote.blob?.salt === remote.salt ? await openWithKey(remote.blob, oldKey) : null;
  const stored = storedVault();
  if (stored?.salt === remote.salt) {
    const local = await openWithKey(stored, oldKey).catch(() => null);
    if (local) data = data ? merge(local, data) : local;
  }
  if (!data) throw new RecoveryError('stale');
  pending = { email, keys, pw, data, expected: remote.blob ? remote.version : -1 };
  return remote.email_sent;
}

/** Step 2: with the emailed code, the server stores the re-encrypted vault, new sign-in and new code in one step. */
async function completeAccount({ email, keys, pw, data, expected }: Pending, email_token: string): Promise<string> {
  const salt = newSalt();
  const key = await deriveKey(pw, salt, ITER);
  const blob = await seal(key, salt, ITER, data);
  const { code, rec } = await createRecoveryFor(key, b64(salt));
  const auth_hash = await cloud.authHash(pw, email);
  await cloud.recoverFinish({ email, proof: keys.proof, email_token, auth_hash, blob, expected, rec });
  markWiped(); // a sync that was already running must not write the old data back
  writeJson(KEYS.vault, blob);
  setRecoveryLocal({ v: 1, ...rec, at: Date.now(), confirmed: false });
  setOpen({ key, salt, iter: ITER, data });
  remove(KEYS.notice);
  try {
    rememberAccount(await connect({ email, masterPw: pw, create: false, local: { key, salt, iter: ITER, data } }));
  } catch {
    setAccount(null); // recovered, but not signed in: Settings offers to sign in again
  }
  return code;
}

/** Vault without an account: everything needed is in this browser. */
async function recoverLocal(keys: CodeKeys, pw: string): Promise<string> {
  const r = getRecoveryLocal();
  const stored = storedVault();
  checkBlob(stored);
  if (r?.salt !== stored.salt) throw new RecoveryError('stale');
  if (keys.ver !== r.ver) throw new RecoveryError('recovery_failed');
  const data = await openWithKey(stored, await unwrapKey(keys, r.wk));
  text('rBtn', 'Saving…');
  const salt = newSalt();
  const key = await deriveKey(pw, salt, ITER);
  setOpen({ key, salt, iter: ITER, data });
  await persist(true);
  const { code, rec } = await createRecoveryFor(key, b64(salt));
  setRecoveryLocal({ v: 1, ...rec, at: Date.now(), confirmed: false });
  return code;
}
