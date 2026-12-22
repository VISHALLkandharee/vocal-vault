// Vocal Vault: notices when you sign in by hand and offers to save the login.
// Runs only if the user turned on "Offer to save new logins". Nothing is sent outside the extension.
(() => {
  if (window.__vvCapture) return; window.__vvCapture = true;
  // never offer to save Vocal Vault's own master password as a website login
  if (/(^|\.)vocalvault\.vishallkumar\.com$/.test(location.hostname)) return;
  const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const hint = i => [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), i.autocomplete].join(' ').toLowerCase();
  const userish = i => ['text', 'email', 'tel'].includes(i.type) && !/search|captcha|otp|one.?time|2fa|verification|coupon|promo/.test(hint(i));
  let lastUser = '', sentFor = '';

  // remember the username typed on step one of two-step logins (Google, Microsoft…)
  document.addEventListener('input', e => {
    const t = e.target; if (t instanceof HTMLInputElement && userish(t) && /user|email|login|phone|account|identifier/.test(hint(t) + ' ' + t.type) && t.value.trim()) lastUser = t.value.trim();
  }, true);

  function snapshot() {
    const pws = [...document.querySelectorAll('input[type=password]')].filter(i => i.value && vis(i));
    if (!pws.length) return null;
    if (pws.length > 1 && pws.some(i => /new-password/.test(i.autocomplete))) return null; // sign-up / change-password forms
    const pw = pws[0];
    const before = [...document.querySelectorAll('input')].filter(i => vis(i) && userish(i) && i.value.trim() && (!pw.form || i.form === pw.form) && (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
    const named = before.filter(i => /user|email|login|phone|account|identifier/.test(hint(i) + ' ' + i.type));
    const u = (named.pop() || before.pop() || null);
    return { username: u ? u.value.trim() : lastUser, password: pw.value };
  }
  function report() {
    const s = snapshot(); if (!s || !s.password) return;
    const sig = s.username + '\u0000' + s.password; if (sig === sentFor) return; sentFor = sig;
    try { chrome.runtime.sendMessage({ type: 'cap-submit', username: s.username, password: s.password }); } catch { }
    setTimeout(ask, 2500); // single-page apps that don't navigate after login
  }
  document.addEventListener('submit', report, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) report(); }, true);
  document.addEventListener('click', e => {
    const b = e.target instanceof Element && e.target.closest('button, input[type=submit], [role=button]');
    if (b && (b.type === 'submit' || /log ?in|sign ?in|continue|next|submit|enter/i.test(b.textContent + ' ' + (b.value || '') + ' ' + (b.getAttribute('aria-label') || '')))) report();
  }, true);

  async function ask() {
    let r; try { r = await chrome.runtime.sendMessage({ type: 'cap-check' }); } catch { return; }
    if (r && r.show) showCard();
  }
  function showCard() {
    if (document.getElementById('vocal-vault-save')) return;
    const f = document.createElement('iframe');
    f.id = 'vocal-vault-save'; f.src = chrome.runtime.getURL('save.html'); f.title = 'Vocal Vault';
    const st = { position: 'fixed', top: '16px', right: '16px', width: '360px', height: '214px', border: '0', 'border-radius': '16px', 'z-index': '2147483647', 'box-shadow': '0 18px 50px rgba(0,0,0,.28)', 'color-scheme': 'normal', background: 'transparent', 'max-width': 'calc(100vw - 32px)' };
    for (const [k, v] of Object.entries(st)) f.style.setProperty(k, v, 'important');
    document.documentElement.appendChild(f);
  }
  chrome.runtime.onMessage.addListener(m => {
    if (m && m.type === 'cap-close') document.getElementById('vocal-vault-save')?.remove();
    if (m && m.type === 'cap-resize') document.getElementById('vocal-vault-save')?.style.setProperty('height', m.h + 'px', 'important');
  });
  if (document.readyState === 'complete') ask(); else addEventListener('load', ask, { once: true });
})();
