// Settings → Account & sync.
import { ago, cloud, codeOf, connect, errMsg, isEmail, merge, openWithKey, openWithPassword, same, seal, SITE, type Connected, type OpenVault } from '@core';
import { memory, store, withVaultLock } from '../storage';
import { $, busy, isTab, onSubmit, text, toast, view } from './dom';
import { renderLists } from './list';
import { enterMain } from './start';
import { clearOpen, S, setOpen } from './state';
import { dropKept, latest, requestSync, saveUnlocked } from './vault';

const openSite = () => chrome.tabs.create({ url: SITE + '/app/' });
$('bDelAcct').onclick = $('uOpenSite').onclick = openSite;

export async function freshAccount() {
  const a = await store.get('account');
  if (!a) return null;
  const f = await cloud.fresh(a);
  if (f !== a) await store.set({ account: f });
  return f;
}
/** `before`: what was open until now. Anything saved from a web page while signing in is included. */
async function remember(r: Connected, before: OpenVault | null = null) {
  await withVaultLock(async () => {
    let { data, blob } = r;
    const theirs = before && (await openWithKey(await store.get('vault'), before.key).catch(() => null));
    const all = theirs ? merge(data, theirs) : data;
    if (!same(all, data)) {
      data = all;
      blob = await seal(r.key, r.salt, r.iter, data);
    }
    setOpen({ ...r, data });
    await store.set({ vault: blob, account: r.session, owner: cloud.uidOf(r.session) ?? '' });
  });
  await store.remove('syncState');
  await saveUnlocked();
}
/** Signing out or erasing removes everything from this browser. */
export async function wipe() {
  await withVaultLock(() => store.remove('vault', 'fail', 'account', 'syncState', 'owner', 'notice'));
  await dropKept();
  await memory.remove('sess');
  clearOpen();
  view('vSetup');
}
/** The account was deleted (maybe on another device): unlink it but keep this browser's passwords. */
async function unlinkGone() {
  await store.remove('account', 'owner', 'syncState');
  renderAccount();
  toast('That account no longer exists, so you’re signed out. Your passwords here are still here.', 5000);
}

async function syncLine() {
  const st = await store.get('syncState');
  if (!st) return 'Not synced yet.';
  if (st.ok) return `Synced ${ago(st.at)}.`;
  if (st.planRequired) return 'Sync paused: your free trial has ended. Your passwords stay on this device.';
  return `Last sync failed (${ago(st.at)}): ${errMsg({ code: st.error, message: st.msg })}`;
}
export async function renderAccount(): Promise<void> {
  const acc = await store.get('account');
  $('acctOut').hidden = !!acc;
  $('acctIn').hidden = !acc;
  if (!acc) return;
  text('aWho', acc.email);
  text('aSync', await syncLine());
  try {
    const s = await cloud.status((await freshAccount())!);
    if (!s) return unlinkGone();
    const p = cloud.describePlan(s);
    const until = s.delete_after && new Date(s.delete_after).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    text('aPlan', until ? `Account scheduled for deletion on ${until}. Open the website to cancel.` : p.label);
    $('bUpgrade').hidden = !p.upgrade || !!until;
    $('bManage').hidden = !p.manage;
  } catch (e) {
    const code = codeOf(e);
    if (code === 'account_gone') return unlinkGone();
    if (code === 'signed_out') {
      await store.remove('account');
      return renderAccount();
    }
    text('aPlan', code === 'offline' ? 'Offline' : '');
  }
}

async function linkAccount(create: boolean) {
  const email = $('aEmail').value.trim();
  const pw = $('acctPw').value;
  text('aErr', '');
  if (!isEmail(email)) return text('aErr', 'Enter a valid email.');
  if (!pw) return text('aErr', 'Enter your master password.');
  const owner = (await store.get('owner')) || null;
  const samePw = await openWithPassword(await store.get('vault'), pw).then(
    () => true,
    () => false,
  );
  const local = await latest();
  if (!local) return;
  if (create && !samePw) return text('aErr', 'That isn’t this vault’s master password. Your account must use the same one.');
  // only merge this browser's passwords into an account if they're this person's (same master password, or linked before)
  const n = local.data.entries.length;
  if (!create && n && !samePw && !owner)
    return text(
      'aErr',
      `This browser already has ${n} saved password${n === 1 ? '' : 's'} under a different master password, so they can’t go into that account. Download a backup, then Erase vault, and sign in again.`,
    );
  const other = $(create ? 'bSignIn' : 'bCreate');
  other.disabled = true;
  await busy($(create ? 'bCreate' : 'bSignIn'), 'Working…', async () => {
    try {
      const r = await connect({ email, masterPw: pw, create, local, owner });
      await remember(r, local);
      $('acctPw').value = '';
      renderLists();
      toast(
        r.created
          ? 'Account created — your 14-day Pro trial has started'
          : samePw
            ? 'Signed in — vault synced'
            : 'Signed in. This browser now opens with that account’s master password.',
        5000,
      );
      await requestSync();
      renderAccount();
    } catch (e) {
      text('aErr', errMsg(e));
    }
  });
  other.disabled = false;
}
$('bCreate').onclick = () => linkAccount(true);
$('bSignIn').onclick = () => linkAccount(false);
$('bUpgrade').onclick = async () => {
  try {
    chrome.tabs.create({ url: cloud.upgradeUrl((await freshAccount())!) });
  } catch (e) {
    toast(errMsg(e));
  }
};
$('bManage').onclick = () =>
  busy($('bManage'), 'Opening…', async () => {
    try {
      chrome.tabs.create({ url: await cloud.portalUrl((await freshAccount())!) });
    } catch (e) {
      toast(errMsg(e));
    }
  });
$('bSyncNow').onclick = async () => {
  text('aSync', 'Syncing…');
  const r = await requestSync();
  if (r?.error) toast(errMsg({ code: r.error, message: r.msg }));
  renderAccount();
};

/* ---------- sign out ---------- */
export function resetSignOut() {
  const b = $('bSignOut');
  delete b.dataset.armed;
  b.disabled = false;
  b.textContent = 'Sign out';
}
$('bSignOut').onclick = async () => {
  const b = $('bSignOut');
  if (!b.dataset.armed) {
    b.dataset.armed = 'ask';
    b.textContent = 'Tap to confirm';
    return toast('Signing out removes your passwords from this browser. They stay in your account, so signing in brings them back.', 5000);
  }
  b.disabled = true;
  if (b.dataset.armed === 'ask') {
    b.textContent = 'Saving…';
    const r = await requestSync();
    if (!r || r.error || r.planRequired || (await store.get('kept'))?.length) {
      b.disabled = false;
      b.dataset.armed = 'force';
      b.textContent = 'Sign out anyway';
      return toast(
        r?.planRequired
          ? 'Sync is paused, so recent changes aren’t in the cloud. Download a backup first if you need them.'
          : 'Couldn’t save to the cloud. Download a backup first if you need recent changes.',
        6000,
      );
    }
  }
  b.textContent = 'Signing out…';
  const a = await store.get('account');
  if (a) await Promise.race([cloud.signOut(a), new Promise((r) => setTimeout(r, 1500))]);
  await wipe();
  resetSignOut();
  toast('Signed out. Your passwords were removed from this browser.', 4000);
};

/* ---------- a new browser: sign in and pull the vault down ---------- */
$('bShowSignIn').onclick = () => {
  $('fSetupIn').hidden = false;
  $('fSetup').hidden = $('bShowSignIn').hidden = true;
  $('siEmail').focus();
};
onSubmit('fSetupIn', async () => {
  text('siErr', '');
  await busy($('siBtn'), 'Signing in…', async () => {
    try {
      await remember(await connect({ email: $('siEmail').value.trim(), masterPw: $('siPw').value, create: false, local: null }));
      $('siPw').value = '';
      if (isTab) view('vMic');
      else await enterMain();
      const n = S.vault!.entries.length;
      toast(`Signed in — ${n} account${n === 1 ? '' : 's'} downloaded`);
    } catch (e) {
      text('siErr', errMsg(e));
    }
  });
});
