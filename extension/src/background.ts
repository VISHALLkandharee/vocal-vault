// Service worker: auto-lock, background sync, clipboard clearing, onboarding, and "Save this login?".
import {
  b64, baseDomain, codeOf, core, exportKey, importKey, keepAside, matchesSite, merge, norm, openWithKey, seal, syncOnce, uid, unb64, voiceKeyClash,
  type OpenVault, type VaultData,
} from '@core'; // prettier-ignore
import type { CaptureInfo, CaptureSaved, Message, SyncReply } from './messages';
import { memory, store, withVaultLock, type Captured } from './storage';

async function ensureAlarms() {
  if (!(await chrome.alarms.get('vv-lock'))) chrome.alarms.create('vv-lock', { periodInMinutes: 1 });
  if (!(await chrome.alarms.get('vv-sync'))) chrome.alarms.create('vv-sync', { periodInMinutes: 5 });
}
ensureAlarms();

chrome.runtime.onInstalled.addListener(({ reason }) => {
  ensureAlarms();
  if (reason === 'install') chrome.tabs.create({ url: 'popup.html?tab=1#welcome' });
});

chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (name === 'vv-lock') {
    const sess = await memory.get('sess');
    const minutes = (await store.get('prefs'))?.lock || 15;
    if (sess && Date.now() - sess.last > minutes * 60_000) await memory.remove('sess');
    const held = await memory.get('held');
    if (held && Date.now() - held.last > minutes * 60_000) await memory.remove('held');
  }
  if (name === 'vv-sync') runSync();
  if (name === 'vv-clip') await clearClipboard();
});

// Chrome keeps the reply channel open only if the listener returns true.
chrome.runtime.onMessage.addListener((msg: Message | undefined, sender, reply: (r?: unknown) => void) => {
  switch (msg?.type) {
    case 'speak':
      if (msg.wait) {
        speak(msg.text, () => reply({ ok: true }));
        return true;
      }
      speak(msg.text);
      reply({ ok: true });
      return;
    case 'clip-copied':
      chrome.alarms.create('vv-clip', { when: Date.now() + 30_000 });
      reply({ ok: true });
      return;
    case 'sync':
      runSync().then(reply, (e) => reply({ error: 'internal', msg: String(e?.message || e) }));
      return true;
    case 'cap-submit':
    case 'cap-check':
    case 'cap-info':
    case 'cap-save':
    case 'cap-dismiss':
    case 'cap-fit':
      handleCapture(msg, sender).then(reply, () => reply({ ok: false }));
      return true;
  }
  return;
});

/* ---------- spoken replies (they keep going after the popup closes; never passwords) ---------- */
/** done: called once the sentence has finished or was cut off, so the popup can listen again afterwards. */
async function speak(text: string, done?: () => void) {
  let called = false;
  const finish = () => {
    if (called) return;
    called = true;
    done?.();
  };
  const t = String(text || '').slice(0, 200);
  if (!t || (await store.get('prefs'))?.speak === false) return finish();
  chrome.tts.stop();
  chrome.tts.speak(t, {
    lang: 'en-US',
    rate: 1.05,
    enqueue: false,
    onEvent: (e) => {
      if (['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) finish();
    },
  });
}

/* ---------- sync: one round at a time; a request during a round schedules one more ---------- */
let running: Promise<SyncReply> | null = null;
let again = false;
function runSync(): Promise<SyncReply> {
  if (running) {
    again = true;
    return running;
  }
  running = syncRound().finally(() => {
    running = null;
    if (!again) return;
    again = false;
    runSync();
  });
  return running;
}

/** The vault as saved, if it's unlocked. */
async function openVault(): Promise<(OpenVault & { ct: string }) | null> {
  const sess = await memory.get('sess'); // the key only exists while unlocked
  const vault = await store.get('vault');
  if (!sess || !vault) return null;
  try {
    const key = await importKey(sess.k);
    return { key, salt: unb64(sess.salt), iter: sess.iter, data: await openWithKey(vault, key), ct: vault.ct };
  } catch {
    return null;
  }
}

async function syncRound(): Promise<SyncReply> {
  const account = await store.get('account');
  if (!account || !(await store.get('vault'))) return { off: true };
  const open = await openVault();
  if (!open) return { locked: true };
  const synced = (await store.get('syncState'))?.ct;
  let ct = open.ct;
  try {
    const { remoteBlob, ...r } = await syncOnce({
      ...open,
      session: account,
      // the popup may have saved while we were talking to the server: fold its changes in, never overwrite them
      saveLocal: (blob, merged) =>
        withVaultLock(async () => {
          const cur = await store.get('vault');
          if (!cur) return; // erased or signed out meanwhile
          if (cur.ct !== open.ct) {
            let theirs: VaultData;
            try {
              theirs = await openWithKey(cur, open.key);
            } catch {
              return; // master password changed meanwhile
            }
            blob = await seal(open.key, open.salt, open.iter, merge(theirs, merged));
            again = true;
          } else ct = blob.ct;
          await store.set({ vault: blob });
        }),
      saveSession: async (s) => {
        if (await store.get('account')) await store.set({ account: s });
      },
    });
    await withVaultLock(async () => {
      const cur = await store.get('vault');
      if (r.pwChanged && remoteBlob && cur?.salt === b64(open.salt)) {
        if (cur.ct !== synced) {
          // not all of it had synced: keep it aside until the new password is entered
          const data = await openWithKey(cur, open.key);
          await store.set({ kept: await keepAside((await store.get('kept')) ?? [], { ...open, data }) });
          await memory.set({ held: { k: await exportKey(open.key), salt: cur.salt, last: Date.now() } });
        }
        // master password was changed on another device: take the new vault and ask for the new password
        await store.set({ vault: remoteBlob, notice: 'pwchanged' });
        await memory.remove('sess');
      }
    });
    await store.set({
      syncState: { at: Date.now(), ok: !r.planRequired && !r.pwChanged, planRequired: !!r.planRequired, ct: r.planRequired || r.pwChanged ? synced : ct },
    });
    return r;
  } catch (e) {
    const code = codeOf(e) || 'error';
    const msg = (e as Error).message;
    if (code === 'signed_out') await store.remove('account');
    if (code === 'account_gone') await store.remove('account', 'owner');
    await store.set({ syncState: { at: Date.now(), ok: false, error: code, msg, ct: synced } });
    return { error: code, msg };
  }
}

/* ---------- "Save this login?" (opt-in: needs the optional https host permission) ---------- */
const CAPTURE_ID = 'vv-capture';
const CAPTURE_TTL = 180_000;
const HTTPS_SITES = { origins: ['https://*/*'] };

async function syncCaptureScript() {
  const has = await chrome.permissions.contains(HTTPS_SITES);
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [CAPTURE_ID] })).length > 0;
  if (has && !registered)
    await chrome.scripting.registerContentScripts([{ id: CAPTURE_ID, matches: ['https://*/*'], js: ['capture.js'], runAt: 'document_idle', allFrames: false }]);
  if (!has && registered) await chrome.scripting.unregisterContentScripts({ ids: [CAPTURE_ID] });
}
chrome.permissions.onAdded.addListener(() => void syncCaptureScript());
chrome.permissions.onRemoved.addListener(() => void syncCaptureScript());
syncCaptureScript();

function siteOf(url = '') {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? { host: u.hostname, base: baseDomain(u.hostname) } : null;
  } catch {
    return null;
  }
}
function findExisting(data: VaultData, { host, username }: Captured) {
  const here = data.entries.filter((e) => matchesSite(e, host));
  const u = username.toLowerCase();
  return here.find((e) => (e.username || '').toLowerCase() === u) || (!u && here.length === 1 ? here[0] : undefined);
}
function suggestKey(data: VaultData | undefined, base: string) {
  const word = base.split('.')[0]!.replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase() || 'login'; // prettier-ignore
  const taken = new Set(data?.entries.flatMap((e) => [e.keyName, ...(e.aliases || [])].map(norm)));
  let k = word;
  for (let n = 2; taken.has(norm(k)); n++) k = `${word} ${n}`;
  return k;
}
const siteName = (base: string) => base.charAt(0).toUpperCase() + base.split('.')[0]!.slice(1);

type CaptureMessage = Extract<Message, { type: `cap-${string}` }>;
async function handleCapture(msg: CaptureMessage, sender: chrome.runtime.MessageSender): Promise<CaptureInfo | CaptureSaved | { show: boolean }> {
  const tabId = sender.tab?.id;
  if (tabId == null) return { ok: false };
  const caps = (await memory.get('caps')) || {};
  const cap = caps[tabId];
  const forget = async () => {
    delete caps[tabId];
    await memory.set({ caps });
  };
  switch (msg.type) {
    case 'cap-submit': {
      const site = siteOf(sender.url);
      if (!site || !msg.password) return { ok: false };
      if (/(^|\.)vocalvault\.vishallkumar\.com$/.test(site.host)) return { ok: false }; // never Vocal Vault's own master password
      if ((await store.get('prefs'))?.neverSave?.includes(site.base)) return { ok: false };
      caps[tabId] = {
        ...site,
        username: String(msg.username || '').slice(0, 200),
        password: String(msg.password).slice(0, 500),
        at: Date.now(),
      };
      await memory.set({ caps });
      return { ok: true };
    }
    case 'cap-check': {
      const site = siteOf(sender.url);
      if (!cap || Date.now() - cap.at > CAPTURE_TTL || site?.base !== cap.base) return { show: false };
      const v = await openVault();
      if (v && findExisting(v.data, cap)?.password === cap.password) {
        await forget();
        return { show: false };
      }
      return { show: true };
    }
    case 'cap-info': {
      if (!cap) return { ok: false };
      const v = await openVault();
      const known = v && findExisting(v.data, cap);
      return {
        ok: true,
        locked: !v,
        mode: known ? 'update' : 'save',
        base: cap.base,
        username: cap.username,
        service: known ? known.service : siteName(cap.base),
        suggestedKey: suggestKey(v?.data, cap.base),
      };
    }
    case 'cap-save': {
      if (!cap) return { ok: false, error: 'This login expired. Sign in again to save it.' };
      const saved = await withVaultLock(async () => {
        const v = await openVault();
        if (!v) return { ok: false, locked: true };
        const now = Date.now();
        const known = findExisting(v.data, cap);
        let keyName: string;
        if (known) {
          known.password = cap.password;
          if (cap.username && !known.username) known.username = cap.username;
          known.updated = now;
          keyName = known.keyName;
        } else {
          keyName = String(msg.voiceKey || '').trim() || suggestKey(v.data, cap.base);
          if (!core(keyName).length) return { ok: false, error: 'Use a real word as the voice key, like “insta”.' };
          const clash = voiceKeyClash(v.data.entries, [keyName]);
          if (clash) return { ok: false, error: `“${keyName}” is already used for ${clash.entry.service}. Pick another.` };
          const { base, username, password } = cap;
          v.data.entries.push({ id: uid(), service: siteName(base), keyName, aliases: [], sites: [base], username, password, notes: '', created: now, updated: now }); // prettier-ignore
        }
        v.data.updated = now;
        await store.set({ vault: await seal(v.key, v.salt, v.iter, v.data) });
        return { ok: true, keyName, updated: !!known };
      });
      if (!saved.ok) return saved;
      await forget();
      runSync();
      return saved;
    }
    case 'cap-dismiss': {
      if (cap) await forget();
      if (msg.never && cap) {
        const prefs = (await store.get('prefs')) || {};
        await store.set({ prefs: { ...prefs, neverSave: [...new Set([...(prefs.neverSave || []), cap.base])] } });
      }
      chrome.tabs.sendMessage(tabId, { type: 'cap-close' }).catch(() => {});
      return { ok: true };
    }
    case 'cap-fit':
      chrome.tabs.sendMessage(tabId, { type: 'cap-resize', h: Math.min(320, Math.max(120, msg.h | 0)) }).catch(() => {});
      return { ok: true };
  }
}

/* ---------- clipboard: the service worker has no page, so clearing goes through a short-lived offscreen one ---------- */
async function clearClipboard() {
  try {
    if (!(await chrome.offscreen.hasDocument()))
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: [chrome.offscreen.Reason.CLIPBOARD],
        justification: 'Clear a copied password from the clipboard after 30 seconds',
      });
    await chrome.runtime.sendMessage({ type: 'clear-clipboard', target: 'offscreen' });
  } catch {
    /* best effort */
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}
