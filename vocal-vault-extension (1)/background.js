// Vocal Vault service worker: auto-lock, clipboard clearing, onboarding.
'use strict';

async function ensureAlarm() {
  if (!(await chrome.alarms.get('vv-lock'))) chrome.alarms.create('vv-lock', { periodInMinutes: 1 });
}
ensureAlarm();

chrome.runtime.onInstalled.addListener(({ reason }) => {
  ensureAlarm();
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
  if (a.name === 'vv-clip') await clearClipboard();
});

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg && msg.type === 'clip-copied') {
    chrome.alarms.create('vv-clip', { when: Date.now() + 30000 });
    reply({ ok: true });
  }
});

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
