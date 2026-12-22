// Account & sync: linking an account, syncing, plan, signing out and deleting.
import { ago, b64, cloud, codeOf, connect, errMsg, isEmail, openWithPassword, syncOnce, type Connected, type OpenVault, type SyncResult } from '@core';
import { $, busy, hide, onSubmit, text, toast, focusSoon } from './dom';
import { refreshAnswer, renderList, renderLocalNote } from './list';
import { enterApp, lockForNewPassword } from './lock';
import { ensureRecovery, uploadRecovery } from './recovery';
import { clearOpen, getOpen, S } from './state';
import { getAccount, getKept, getRecoveryLocal, KEYS, read, readJson, remove, setAccount, storedVault, tab, TAB_KEYS, write, writeJson } from './storage';
import { adopt, dropKept, dropUnlocked, latest, markWiped, replaceWithRemote, saveSynced, saveUnlocked, syncStart, wipeCount } from './vault';

const DAY = 864e5;
const formatDay = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/** The signed-in session, renewed if needed; null without an account. */
export async function freshAccount() {
  const a = getAccount();
  if (!a) return null;
  const f = await cloud.fresh(a);
  if (f !== a) setAccount(f);
  return f;
}
function setOwner(s: Parameters<typeof cloud.uidOf>[0]) {
  const id = cloud.uidOf(s);
  if (id) write(KEYS.owner, id);
}
/** Adopts the result of signing in: vault, key and account. */
export async function rememberAccount(r: Connected, before: OpenVault | null = null) {
  await adopt(r, before);
  setAccount(r.session);
  setOwner(r.session);
  remove(KEYS.syncState);
}
{
  const a = getAccount(); // devices linked before owners were recorded
  if (a && !read(KEYS.owner)) setOwner(a);
}

/* ---------- unlinking ---------- */
/** Removes every trace of the vault and account from this device, then reloads into a clean start screen. */
export async function wipeDevice(message: string, { signOut = true } = {}) {
  markWiped();
  const a = getAccount();
  remove(KEYS.vault, KEYS.fail, KEYS.account, KEYS.syncState, KEYS.notice, KEYS.owner, KEYS.recovery);
  dropKept();
  dropUnlocked();
  clearOpen();
  tab.set(TAB_KEYS.flash, message);
  if (signOut && a) await Promise.race([cloud.signOut(a), new Promise((r) => setTimeout(r, 1500))]);
  location.reload();
}
const STILL_HERE = 'Your passwords on this device are still here.';
/** The saved sign-in no longer works (expired or revoked). */
function signInEnded() {
  setAccount(null);
  remove(KEYS.syncState);
  renderAccount();
  toast(`Your sign-in ended, so you’re signed out. Sign in again to sync. ${STILL_HERE}`, 6000);
}
/** The account was deleted, maybe on another device. */
function accountGone() {
  setAccount(null);
  remove(KEYS.owner, KEYS.syncState);
  renderAccount();
  toast(`That account no longer exists, so you’re signed out. ${STILL_HERE}`, 6000);
}
/** Deals with errors that mean this device is no longer signed in. Returns true if that's what it was. */
function handledSignedOut(e: unknown): boolean {
  const code = codeOf(e);
  if (code === 'account_gone') accountGone();
  else if (code === 'signed_out' || code === 'expired') signInEnded();
  else return false;
  return true;
}
// Another tab signed out, deleted or erased: reload so this tab doesn't keep showing or saving old data.
window.addEventListener('storage', (e) => {
  if (e.storageArea !== localStorage) return;
  const removed = (e.key === KEYS.vault || e.key === KEYS.account) && e.newValue === null && e.oldValue !== null;
  if (e.key === null || removed) location.reload();
});

/* ---------- sync ---------- */
interface SyncState {
  at: number;
  ok: boolean;
  planRequired?: boolean;
  error?: string;
  msg?: string;
  /** The stored vault (its `ct`) that is known to be in the cloud. */
  ct?: string;
}
const setSyncState = (s: Omit<SyncState, 'at'>) => writeJson(KEYS.syncState, { at: Date.now(), ct: readJson<SyncState>(KEYS.syncState)?.ct, ...s });
type Outcome = SyncResult & { error?: string; msg?: string };

let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<Outcome> | null = null;
export function scheduleSync() {
  clearTimeout(timer);
  timer = setTimeout(syncNow, 1200);
}
export async function syncNow(): Promise<Outcome | null> {
  if (!getAccount() || !getOpen()) return null;
  running ??= syncRound().finally(() => {
    running = null;
    if ($('dSet').open) renderAccount();
  });
  return running;
}
async function syncRound(): Promise<Outcome> {
  const open = getOpen()!;
  const start = syncStart();
  const wiped = () => start.wipe !== wipeCount();
  let again = false;
  let ct = start.ct;
  try {
    const r: Outcome = await syncOnce({
      ...open,
      session: getAccount()!,
      saveLocal: async (blob, data) => {
        again = await saveSynced(start, open.key, blob, data);
        ct = blob.ct;
      },
      saveSession: (s) => {
        if (!wiped() && getAccount()) setAccount(s);
      },
    });
    if (wiped()) return { error: 'wiped' };
    if (r.pwChanged) {
      if (await replaceWithRemote(open, r.remoteBlob!, readJson<SyncState>(KEYS.syncState)?.ct)) lockForNewPassword();
      return r;
    }
    if (r.changed && S.vault) {
      renderList();
      refreshAnswer();
    }
    if (again) scheduleSync();
    setSyncState({ ok: !r.planRequired, planRequired: !!r.planRequired, ...(r.planRequired ? {} : { ct }) });
    const rec = getRecoveryLocal();
    if (rec?.pending && rec.salt === b64(open.salt)) uploadRecovery(rec);
    return r;
  } catch (e) {
    if (wiped()) return { error: 'wiped' };
    const code = codeOf(e);
    if (code === 'account_gone') accountGone();
    else {
      if (code === 'signed_out') setAccount(null);
      setSyncState({ ok: false, error: code, msg: (e as Error).message });
    }
    return { error: code ?? 'internal', msg: (e as Error).message };
  }
}
setInterval(() => {
  if (S.vault && !document.hidden) syncNow();
}, 300_000);
document.addEventListener('visibilitychange', () => {
  if (S.vault && !document.hidden) syncNow();
});

/* ---------- Settings → Account & sync ---------- */
function syncLine(): string {
  const st = readJson<SyncState>(KEYS.syncState);
  if (!st) return 'Not synced yet.';
  if (st.ok) return `Synced ${ago(st.at)}.`;
  if (st.planRequired) return 'Sync paused: your free trial has ended. Your passwords stay on this device.';
  return `Last sync failed (${ago(st.at)}): ${errMsg({ code: st.error, message: st.msg })}`;
}
export async function renderAccount() {
  const acc = getAccount();
  renderLocalNote();
  hide('acctOut', !!acc);
  hide('acctIn', !acc);
  if (!acc) return;
  text('aWho', acc.email);
  text('aSync', syncLine());
  try {
    const st = await cloud.status((await freshAccount())!);
    if (!st) return accountGone();
    const plan = cloud.describePlan(st);
    text('aPlan', plan.label);
    hide('bUpgrade', !plan.upgrade || !!st.delete_after);
    hide('bManage', !plan.manage);
    hide('aDel', !st.delete_after);
    hide('bDelAcct', !!st.delete_after);
    if (st.delete_after) text('aDelTxt', `This account will be deleted on ${formatDay(new Date(st.delete_after))}. Cancel to keep it.`);
  } catch (e) {
    if (!handledSignedOut(e)) text('aPlan', codeOf(e) === 'offline' ? 'Offline' : '');
  }
}

async function linkAccount(create: boolean) {
  const email = $('aEmail').value.trim();
  const pw = $('acctPw').value;
  text('aErr', '');
  if (!isEmail(email)) return text('aErr', 'Enter a valid email.');
  if (!pw) return text('aErr', 'Enter your master password.');
  const samePw = await openWithPassword(storedVault(), pw).then(
    () => true,
    () => false,
  );
  const local = await latest();
  if (!local) return;
  if (create && !samePw) return text('aErr', 'That isn’t this vault’s master password. Your account must use the same one.');
  // Passwords already on this device only go into an account if they're this person's: same master password, or linked before.
  const n = local.data.entries.length;
  if (!create && n && !samePw && !read(KEYS.owner))
    return text(
      'aErr',
      `This device already has ${n} saved password${n === 1 ? '' : 's'} under a different master password, so they can’t go into that account. Download a backup, then Erase vault, and sign in again.`,
    );
  const other = $(create ? 'bSignIn' : 'bCreate');
  other.disabled = true;
  await busy($(create ? 'bCreate' : 'bSignIn'), 'Working…', async () => {
    try {
      const r = await connect({ email, masterPw: pw, create, local, owner: read(KEYS.owner) });
      await rememberAccount(r, local);
      saveUnlocked();
      $('acctPw').value = '';
      renderList();
      toast(
        r.created
          ? 'Account created — your 14-day Pro trial has started'
          : samePw
            ? 'Signed in — vault synced'
            : 'Signed in. This device now opens with that account’s master password.',
        6000,
      );
      await syncNow();
      renderAccount();
      checkScheduledDeletion();
      ensureRecovery();
    } catch (e) {
      text('aErr', errMsg(e));
    }
  });
  other.disabled = false;
}
$('bCreate').onclick = () => linkAccount(true);
$('bSignIn').onclick = () => linkAccount(false);
$('bSyncNow').onclick = async () => {
  text('aSync', 'Syncing…');
  const r = await syncNow();
  if (r?.error) toast(errMsg({ code: r.error, message: r.msg }));
  renderAccount();
};

// a new device: sign in and pull the vault down
onSubmit('fSetupIn', async () => {
  text('siErr', '');
  if (storedVault()) return location.reload(); // made in another tab meanwhile: never write over it
  await busy($('siBtn'), 'Signing in…', async () => {
    try {
      await rememberAccount(await connect({ email: $('siEmail').value.trim(), masterPw: $('siPw').value, create: false, local: null }));
      $('siPw').value = '';
      const n = S.vault!.entries.length;
      enterApp();
      toast(`Signed in — ${n} account${n === 1 ? '' : 's'} downloaded`);
    } catch (e) {
      text('siErr', errMsg(e));
    }
  });
});

/* ---------- plan ---------- */
$('bUpgrade').onclick = async () => {
  try {
    location.href = cloud.upgradeUrl((await freshAccount())!);
  } catch (e) {
    toast(errMsg(e));
  }
};
$('bManage').onclick = () =>
  busy($('bManage'), 'Opening…', async () => {
    try {
      location.href = await cloud.portalUrl((await freshAccount())!);
    } catch (e) {
      toast(errMsg(e));
    }
  });

/* ---------- sign out: removes this account's vault from the device; it stays in the cloud ---------- */
function resetSignOut() {
  const b = $('bSignOut');
  delete b.dataset.armed;
  b.disabled = false;
  b.textContent = 'Sign out';
}
$('dSet').addEventListener('close', resetSignOut);
$('bSignOut').onclick = async () => {
  const b = $('bSignOut');
  if (!b.dataset.armed) {
    b.dataset.armed = 'ask';
    b.textContent = 'Tap to confirm';
    toast('Signing out removes your passwords from this device. They stay in your account, so signing in brings them back.', 6000);
    return;
  }
  b.disabled = true;
  if (b.dataset.armed === 'ask') {
    b.textContent = 'Saving to cloud…';
    if (running) await running; // that round may have started before the latest edit
    const r = await syncNow();
    if (!r || r.error || r.planRequired || getKept().length) {
      b.disabled = false;
      b.dataset.armed = 'force';
      b.textContent = 'Sign out anyway';
      toast(
        r?.planRequired
          ? 'Sync is paused, so recent changes aren’t in the cloud. Download a backup first if you need them.'
          : 'Couldn’t save to the cloud. Download a backup first if you need recent changes.',
        6000,
      );
      return;
    }
  }
  b.textContent = 'Signing out…';
  await wipeDevice('Signed out. The vault was removed from this device; sign in to get it back.');
};

/* ---------- delete account: 7 days to change your mind ---------- */
const LIVE_SUBSCRIPTION = ['active', 'trialing', 'past_due', 'paused'];
$('bDelAcct').onclick = async () => {
  const b = $('bDelAcct');
  b.disabled = true;
  try {
    const st = await cloud.status((await freshAccount())!);
    if (!st) return accountGone();
    if (st.delete_after) return void renderAccount();
    text('delWhen', formatDay(new Date(Date.now() + 7 * DAY)));
    hide('delPlan', !(st.has_subscription && LIVE_SUBSCRIPTION.includes(st.subscription_status ?? '')));
    $('delConfirm').value = $('delPw').value = '';
    text('delErr', '');
    $('dDel').showModal();
    focusSoon($('delConfirm'));
  } catch (e) {
    if (!handledSignedOut(e)) toast(errMsg(e), 6000);
  } finally {
    b.disabled = false;
  }
};
const closeDelete = () => {
  $('delPw').value = '';
  $('dDel').close();
};
$('bDelX').onclick = $('bDelCancel').onclick = closeDelete;
onSubmit('fDel', async () => {
  const pw = $('delPw').value;
  text('delErr', '');
  if ($('delConfirm').value.trim().toUpperCase() !== 'DELETE') {
    text('delErr', 'Type DELETE in the first box.');
    return $('delConfirm').focus();
  }
  if (!pw) {
    text('delErr', 'Enter your master password.');
    return $('delPw').focus();
  }
  await busy($('bDelGo'), 'Checking…', async () => {
    try {
      await openWithPassword(storedVault(), pw);
    } catch {
      text('delErr', 'That master password is wrong.');
      return $('delPw').focus();
    }
    text('bDelGo', 'Scheduling…');
    try {
      const r = await cloud.scheduleDelete((await freshAccount())!);
      closeDelete();
      toast(
        `Your account will be deleted on ${formatDay(new Date(r.delete_after))}.${r.renewal_stopped ? ' Your plan won’t renew.' : ''} You can cancel until then in Settings.`,
        8000,
      );
      renderAccount();
    } catch (e) {
      const code = codeOf(e);
      if (code === 'account_gone') {
        closeDelete();
        return wipeDevice('That account was already deleted. Its passwords were removed from this device.', { signOut: false });
      }
      if (code === 'signed_out' || code === 'expired') {
        closeDelete();
        return signInEnded();
      }
      text('delErr', errMsg(e));
    }
  });
});
$('bCancelDel').onclick = async () => {
  let gone = false;
  await busy($('bCancelDel'), 'Cancelling…', async () => {
    try {
      const r = await cloud.cancelDelete((await freshAccount())!);
      toast(
        r.renewal === false
          ? 'Deletion cancelled. Your plan is still set to end, so turn renewal back on in Manage subscription.'
          : 'Deletion cancelled. Your account and cloud copy are safe.',
        7000,
      );
    } catch (e) {
      gone = handledSignedOut(e);
      if (!gone) toast(errMsg(e), 6000);
    }
  });
  if (!gone) renderAccount();
};

/** After unlocking or signing in, says once per tab if this account is scheduled for deletion. */
export async function checkScheduledDeletion() {
  if (!getAccount() || tab.get(TAB_KEYS.deletionNote)) return;
  try {
    const st = await cloud.status((await freshAccount())!);
    if (!st?.delete_after) return;
    tab.set(TAB_KEYS.deletionNote, '1');
    toast(`This account will be deleted on ${formatDay(new Date(st.delete_after))}. Open Settings to cancel.`, 8000);
  } catch {
    /* Settings shows it too */
  }
}
