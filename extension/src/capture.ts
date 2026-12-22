// Notices when you sign in by hand and offers to save the login.
// Runs only if the user turned on "Offer to save new logins". Nothing is sent outside the extension.
import { send } from './messages';

declare global {
  interface Window {
    __vvCapture?: boolean;
  }
}
const CARD_ID = 'vocal-vault-save';
const NAMED = /user|email|login|phone|account|identifier/;

const visible = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
};
const hint = (i: HTMLInputElement) => [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), i.autocomplete].join(' ').toLowerCase();
const userish = (i: HTMLInputElement) =>
  ['text', 'email', 'tel'].includes(i.type) && !/search|captcha|otp|one.?time|2fa|verification|coupon|promo/.test(hint(i));
const named = (i: HTMLInputElement) => NAMED.test(hint(i) + ' ' + i.type);

let lastUser = '';
let sentFor = '';

function snapshot() {
  const pws = [...document.querySelectorAll<HTMLInputElement>('input[type=password]')].filter((i) => i.value && visible(i));
  const pw = pws[0];
  if (!pw) return null;
  if (pws.length > 1 && pws.some((i) => /new-password/.test(i.autocomplete))) return null; // sign-up / change-password forms
  const before = [...document.querySelectorAll('input')].filter(
    (i) => visible(i) && userish(i) && i.value.trim() && (!pw.form || i.form === pw.form) && i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
  const user = before.filter(named).pop() || before.pop();
  return { username: user ? user.value.trim() : lastUser, password: pw.value };
}
function report() {
  const s = snapshot();
  if (!s) return;
  const signature = s.username + '\0' + s.password;
  if (signature === sentFor) return;
  sentFor = signature;
  try {
    send({ type: 'cap-submit', ...s }).catch(() => {});
  } catch {
    return; // the extension was updated or removed since this page loaded
  }
  setTimeout(ask, 2500); // single-page apps that don't navigate after login
}
async function ask() {
  try {
    if ((await send({ type: 'cap-check' }))?.show) showCard();
  } catch {
    /* as above */
  }
}
function showCard() {
  if (document.getElementById(CARD_ID)) return;
  const f = document.createElement('iframe');
  f.id = CARD_ID;
  f.src = chrome.runtime.getURL('save.html');
  f.title = 'Vocal Vault';
  const style = {
    position: 'fixed', top: '16px', right: '16px', width: '360px', height: '214px', border: '0', 'border-radius': '16px',
    'z-index': '2147483647', 'box-shadow': '0 18px 50px rgba(0,0,0,.28)', 'color-scheme': 'normal', background: 'transparent',
    'max-width': 'calc(100vw - 32px)',
  }; // prettier-ignore
  for (const [k, v] of Object.entries(style)) f.style.setProperty(k, v, 'important');
  document.documentElement.appendChild(f);
}

function start() {
  // remember the username typed on step one of two-step logins (Google, Microsoft…)
  document.addEventListener(
    'input',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && userish(t) && named(t) && t.value.trim()) lastUser = t.value.trim();
    },
    true,
  );
  document.addEventListener('submit', report, true);
  document.addEventListener('keydown', (e) => e.key === 'Enter' && e.target instanceof HTMLInputElement && report(), true);
  document.addEventListener(
    'click',
    (e) => {
      const b = e.target instanceof Element && e.target.closest<HTMLButtonElement>('button, input[type=submit], [role=button]');
      if (!b) return;
      const label = `${b.textContent} ${b.value || ''} ${b.getAttribute('aria-label') || ''}`;
      if (b.type === 'submit' || /log ?in|sign ?in|continue|next|submit|enter/i.test(label)) report();
    },
    true,
  );
  chrome.runtime.onMessage.addListener((m: { type?: string; h?: number } | undefined) => {
    const card = document.getElementById(CARD_ID);
    if (m?.type === 'cap-close') card?.remove();
    if (m?.type === 'cap-resize') card?.style.setProperty('height', m.h + 'px', 'important');
  });
  if (document.readyState === 'complete') ask();
  else addEventListener('load', ask, { once: true });
}

// never offer to save Vocal Vault's own master password as a website login
if (!window.__vvCapture && !/(^|\.)vocalvault\.vishallkumar\.com$/.test(location.hostname)) {
  window.__vvCapture = true;
  start();
}
