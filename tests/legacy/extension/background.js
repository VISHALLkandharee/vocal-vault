// Vocal Vault service worker: auto-lock, background sync, clipboard clearing, onboarding.
'use strict';
importScripts('core.js', 'sync.js');

async function ensureAlarms() {
  if (!(await chrome.alarms.get('vv-lock'))) chrome.alarms.create('vv-lock', { periodInMinutes: 1 });
  if (!(await chrome.alarms.get('vv-sync'))) chrome.alarms.create('vv-sync', { periodInMinutes: 5 });
}
ensureAlarms();

chrome.runtime.onInstalled.addListener(({ reason }) => {
  ensureAlarms();
  if (reason === 'install') chrome.tabs.create({ url: 'popup.html?tab=1#welcome' });
});

chrome.alarms.onAlarm.addListener(async a => {
  if (a.name === 'vv-lock') {
    const { sess } = await chrome.storage.session.get('sess');
    if (!sess) return;
    const { prefs } = await chrome.storage.local.get('prefs');
    const mins = (prefs && prefs.lock) || 15;
    if (Date.now() - sess.last > mins * 60000) await chrome.storage.session.remove('sess');
  }
  if (a.name === 'vv-sync') runSync();
  if (a.name === 'vv-clip') await clearClipboard();
});

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (!msg) return;
  if (msg.type === 'speak') { if (msg.wait) { speak(msg.text, reply); return true; } speak(msg.text); reply({ ok: true }); return; }
  if (msg.type === 'clip-copied') { chrome.alarms.create('vv-clip', { when: Date.now() + 30000 }); reply({ ok: true }); }
  if (msg.type === 'sync') { runSync().then(reply, e => reply({ error: 'internal', msg: String(e && e.message || e) })); return true; }
  if (typeof msg.type === 'string' && msg.type.startsWith('cap-')) { handleCapture(msg, _s).then(reply, () => reply({ ok: false })); return true; }
});

/* ---------- spoken replies (chrome.tts keeps talking after the popup closes; never speaks passwords) ---------- */
// done(): called once the sentence has finished (or was cut off), so the popup can listen again afterwards
async function speak(text, done) {
  const finish = () => { if (done) { const d = done; done = null; try { d({ ok: true }); } catch { } } };
  const { prefs } = await chrome.storage.local.get('prefs');
  const t = String(text || '').slice(0, 200);
  if ((prefs && prefs.speak === false) || !t) return finish();
  chrome.tts.stop();
  chrome.tts.speak(t, { lang: 'en-US', rate: 1.05, enqueue: false, onEvent: e => { if (['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) finish(); } });
}

/* ---------- sync: one round at a time; a request during a round schedules one more ---------- */
let running = null, again = false;
function runSync() {
  if (running) { again = true; return running; }
  running = syncRound().finally(() => { running = null; if (again) { again = false; runSync(); } });
  return running;
}
async function syncRound() {
  const { account, vault: startBlob } = await chrome.storage.local.get(['account', 'vault']);
  if (!account || !startBlob) return { off: true };
  const { sess } = await chrome.storage.session.get('sess');
  if (!sess) return { locked: true }; // the key only exists while unlocked
  const key = await VV.importKey(sess.k);
  let data; try { data = await VV.openWithKey(startBlob, key); } catch { return { locked: true }; }
  const ctx = {
    session: account, key, salt: VV.unb64(sess.salt), iter: sess.iter, data,
    // the popup may have saved while we were talking to the server: fold its changes in, never overwrite them
    saveLocal: async (blob, merged) => {
      const { vault: cur } = await chrome.storage.local.get('vault');
      if (cur && cur.ct !== startBlob.ct) {
        try { const curData = await VV.openWithKey(cur, key); merged = VVSync.merge(curData, merged); blob = await VV.seal(key, ctx.salt, ctx.iter, merged); again = true; } catch { return; }
      }
      await chrome.storage.local.set({ vault: blob });
    },
    saveSession: s => chrome.storage.local.set({ account: s })
  };
  try {
    const r = await VVSync.syncOnce(ctx);
    if (r.pwChanged) {
      // master password was changed on another device: take the new vault and ask for the new password
      await chrome.storage.local.set({ vault: r.remoteBlob, notice: 'pwchanged' });
      await chrome.storage.session.remove('sess');
      delete r.remoteBlob;
    }
    await chrome.storage.local.set({ syncState: { at: Date.now(), ok: !r.planRequired && !r.pwChanged, planRequired: !!r.planRequired } });
    return r;
  } catch (e) {
    if (e.code === 'signed_out') await chrome.storage.local.remove('account');
    if (e.code === 'account_gone') await chrome.storage.local.remove(['account', 'owner']);
    await chrome.storage.local.set({ syncState: { at: Date.now(), ok: false, error: e.code || 'error', msg: e.message } });
    return { error: e.code || 'error', msg: e.message };
  }
}


/* ---------- "Save this login?" (opt-in: needs the optional https host permission) ---------- */
const CAP_ID = 'vv-capture', CAP_TTL = 180000, ORIGINS = { origins: ['https://*/*'] };
async function syncCaptureScript() {
  const has = await chrome.permissions.contains(ORIGINS);
  const regs = await chrome.scripting.getRegisteredContentScripts({ ids: [CAP_ID] });
  if (has && !regs.length) await chrome.scripting.registerContentScripts([{ id: CAP_ID, matches: ['https://*/*'], js: ['capture.js'], runAt: 'document_idle', allFrames: false }]);
  if (!has && regs.length) await chrome.scripting.unregisterContentScripts({ ids: [CAP_ID] });
}
chrome.permissions.onAdded.addListener(() => syncCaptureScript());
chrome.permissions.onRemoved.addListener(() => syncCaptureScript());
syncCaptureScript();

const getCaps = async () => (await chrome.storage.session.get('caps')).caps || {};
const setCaps = c => chrome.storage.session.set({ caps: c });
function siteOf(url) { try { const u = new URL(url); return u.protocol === 'https:' ? { host: u.hostname, base: VV.baseDomain(u.hostname) } : null; } catch { return null; } }
async function openVault() {
  const { sess } = await chrome.storage.session.get('sess'); if (!sess) return null;
  const { vault } = await chrome.storage.local.get('vault'); if (!vault) return null;
  try { const key = await VV.importKey(sess.k); return { key, salt: VV.unb64(sess.salt), iter: sess.iter, data: await VV.openWithKey(vault, key) }; } catch { return null; }
}
function findExisting(data, host, username) {
  const here = data.entries.filter(e => VV.matchesSite(e, host));
  const u = (username || '').toLowerCase();
  return here.find(e => (e.username || '').toLowerCase() === u) || (!u && here.length === 1 ? here[0] : null);
}
function suggestKey(data, base) {
  const word = base.split('.')[0].replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase() || 'login';
  const taken = new Set(data ? data.entries.flatMap(e => [e.keyName, ...(e.aliases || [])].map(VV.norm)) : []);
  let k = word, n = 2; while (taken.has(VV.norm(k))) k = `${word} ${n++}`;
  return k;
}
const pretty = base => { const w = base.split('.')[0]; return w.charAt(0).toUpperCase() + w.slice(1); };

async function handleCapture(msg, sender) {
  const tabId = sender.tab && sender.tab.id; if (tabId == null) return { ok: false };
  const caps = await getCaps(), cap = caps[tabId];
  if (msg.type === 'cap-submit') {
    const site = siteOf(sender.url); if (!site || !msg.password) return { ok: false };
    if (/(^|\.)vocalvault\.vishallkumar\.com$/.test(site.host)) return { ok: false }; // never Vocal Vault's own master password
    const { prefs } = await chrome.storage.local.get('prefs');
    if (((prefs && prefs.neverSave) || []).includes(site.base)) return { ok: false };
    caps[tabId] = { ...site, username: String(msg.username || '').slice(0, 200), password: String(msg.password).slice(0, 500), at: Date.now() };
    await setCaps(caps); return { ok: true };
  }
  if (msg.type === 'cap-check') {
    const site = siteOf(sender.url);
    if (!cap || Date.now() - cap.at > CAP_TTL || !site || site.base !== cap.base) return { show: false };
    const v = await openVault();
    if (v) { const ex = findExisting(v.data, cap.host, cap.username); if (ex && ex.password === cap.password) { delete caps[tabId]; await setCaps(caps); return { show: false }; } }
    return { show: true };
  }
  if (msg.type === 'cap-info') {
    if (!cap) return { ok: false };
    const v = await openVault(), ex = v && findExisting(v.data, cap.host, cap.username);
    return { ok: true, locked: !v, mode: ex ? 'update' : 'save', base: cap.base, username: cap.username, service: ex ? ex.service : pretty(cap.base), suggestedKey: suggestKey(v && v.data, cap.base) };
  }
  if (msg.type === 'cap-save') {
    if (!cap) return { ok: false, error: 'This login expired. Sign in again to save it.' };
    const v = await openVault(); if (!v) return { ok: false, locked: true };
    const now = Date.now(), ex = findExisting(v.data, cap.host, cap.username);
    let keyName;
    if (ex) { ex.password = cap.password; if (cap.username && !ex.username) ex.username = cap.username; ex.updated = now; keyName = ex.keyName; }
    else {
      keyName = String(msg.voiceKey || '').trim() || suggestKey(v.data, cap.base);
      if (!VV.core(keyName).length) return { ok: false, error: 'Use a real word as the voice key, like “insta”.' };
      const clash = v.data.entries.find(o => [o.keyName, ...(o.aliases || [])].map(VV.norm).includes(VV.norm(keyName)));
      if (clash) return { ok: false, error: `“${keyName}” is already used for ${clash.service}. Pick another.` };
      v.data.entries.push({ id: VV.uid(), service: pretty(cap.base), keyName, aliases: [], sites: [cap.base], username: cap.username, password: cap.password, notes: '', created: now, updated: now });
    }
    v.data.updated = now;
    await chrome.storage.local.set({ vault: await VV.seal(v.key, v.salt, v.iter, v.data) });
    delete caps[tabId]; await setCaps(caps);
    runSync();
    return { ok: true, keyName, updated: !!ex };
  }
  if (msg.type === 'cap-dismiss') {
    if (cap) { delete caps[tabId]; await setCaps(caps); }
    if (msg.never && cap) {
      const { prefs = {} } = await chrome.storage.local.get('prefs');
      prefs.neverSave = [...new Set([...(prefs.neverSave || []), cap.base])];
      await chrome.storage.local.set({ prefs });
    }
    chrome.tabs.sendMessage(tabId, { type: 'cap-close' }).catch(() => { });
    return { ok: true };
  }
  if (msg.type === 'cap-fit') { chrome.tabs.sendMessage(tabId, { type: 'cap-resize', h: Math.min(320, Math.max(120, msg.h | 0)) }).catch(() => { }); return { ok: true }; }
}

// The service worker has no DOM, so clearing the clipboard goes through a short-lived offscreen page.
async function clearClipboard() {
  try {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'Clear a copied password from the clipboard after 30 seconds' });
    }
    await chrome.runtime.sendMessage({ type: 'clear-clipboard', target: 'offscreen' });
  } catch (e) { /* best effort */ }
  finally { try { await chrome.offscreen.closeDocument(); } catch { } }
}
