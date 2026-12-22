// Vocal Vault core: encryption + voice matching + page filling.
// Pure functions, no network access. Shared format with the web app (backups are interchangeable).
'use strict';
const VV = (() => {
  const te = new TextEncoder(), td = new TextDecoder();
  const ITER = 600000;

  /* ---------- encoding ---------- */
  function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function unb64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function randInt(n) { const lim = Math.floor(4294967296 / n) * n, a = new Uint32Array(1); do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; }
  const uid = () => crypto.randomUUID();

  /* ---------- crypto ---------- */
  // extractable so the unlocked key can live in chrome.storage.session (RAM only, cleared on browser close / auto-lock)
  async function deriveKey(pw, salt, iter) {
    const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  }
  const exportKey = async k => b64(await crypto.subtle.exportKey('raw', k));
  const importKey = raw => crypto.subtle.importKey('raw', unb64(raw), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
  async function seal(key, salt, iter, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(data)));
    return { app: 'vocal-vault', v: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  }
  function checkBlob(blob) { if (!blob || blob.app !== 'vocal-vault' || !blob.salt || !blob.iv || !blob.ct) throw new Error('format'); }
  async function openWithKey(blob, key) {
    checkBlob(blob);
    let pt; try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.ct)); } catch { throw new Error('password'); }
    const data = JSON.parse(td.decode(pt)); if (!Array.isArray(data.entries)) throw new Error('format');
    return data;
  }
  async function openWithPassword(blob, pw) {
    checkBlob(blob);
    const salt = unb64(blob.salt), iter = blob.iter || ITER, key = await deriveKey(pw, salt, iter);
    return { key, salt, iter, data: await openWithKey(blob, key) };
  }

  /* ---------- passwords ---------- */
  function strength(p) {
    if (!p) return { s: 0, l: '', bits: 0 };
    let pool = 0; if (/[a-z]/.test(p)) pool += 26; if (/[A-Z]/.test(p)) pool += 26; if (/\d/.test(p)) pool += 10; if (/[^a-zA-Z0-9]/.test(p)) pool += 33;
    let bits = p.length * Math.log2(pool || 1); if (/(.)\1\1/.test(p)) bits -= 12;
    if (/^(password|qwerty|123456|letmein|admin|welcome|iloveyou)/i.test(p)) bits = Math.min(bits, 15);
    const s = bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
    return { s, bits: Math.max(0, Math.round(bits)), l: ['', 'Weak', 'Fair', 'Good', 'Strong'][s] };
  }
  function generate(len = 20) {
    const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'], all = sets.join('');
    const out = sets.map(s => s[randInt(s.length)]); while (out.length < len) out.push(all[randInt(all.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = randInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return out.join('');
  }

  /* ---------- voice matching ---------- */
  const NUM = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
  const STOP = new Set('a an the my me i im please hey hi ok okay give show tell get find what whats is are for of to password passwords passcode pass pin key account accounts login log in sign into open copy fetch bring need want can you could would read say do mine this that number code fill'.split(' '));
  function norm(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).map(w => NUM[w] || w).join(' '); }
  const core = s => norm(s).split(' ').filter(t => t && !STOP.has(t));
  function lev(a, b) { if (a === b) return 0; const m = a.length, n = b.length; if (!m) return n; if (!n) return m; let p = Array.from({ length: n + 1 }, (_, i) => i), c = new Array(n + 1); for (let i = 1; i <= m; i++) { c[0] = i; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); [p, c] = [c, p]; } return p[n]; }
  const sim = (a, b) => !a || !b ? 0 : a === b ? 1 : 1 - lev(a, b) / Math.max(a.length, b.length);
  const namesOf = e => [e.keyName, ...(e.aliases || []), e.service].map(norm).filter(Boolean);
  function score(query, e) {
    const full = ' ' + norm(query) + ' ', qt = core(query), qc = qt.join(' '); if (!qc) return 0;
    let best = 0;
    for (const n of namesOf(e)) {
      let s = Math.max(sim(qc, n), sim(qc.replace(/ /g, ''), n.replace(/ /g, '')));
      if (n.length >= 3 && full.includes(' ' + n + ' ')) s = Math.max(s, .96);
      const nt = n.split(' '); let hit = 0; for (const t of nt) { let m = 0; for (const u of qt) m = Math.max(m, sim(t, u)); hit += m; }
      let qcov = 0; for (const u of qt) { let m = 0; for (const t of nt) m = Math.max(m, sim(t, u)); qcov += m; }
      qcov /= qt.length;
      if (qcov >= .9) s = Math.max(s, .75 + .2 * Math.min(1, qt.length / nt.length)); // "gmail" -> "gmail work"
      best = Math.max(best, s, hit / nt.length * .92);
    }
    return best;
  }
  // site boost: when two entries sound alike, prefer the one linked to the current site
  function rank(entries, alts, host) {
    const out = entries.map(e => ({ e, s: Math.max(0, ...alts.map(q => score(q, e))) }));
    if (host) for (const x of out) if (x.s >= .6 && matchesSite(x.e, host)) x.s += .05;
    return out.filter(x => x.s >= .6).sort((a, b) => b.s - a.s);
  }
  function intent(text) {
    const n = norm(text);
    if (/^(lock|lock (the )?(app|vault)|close( the)? vault|lock it)$/.test(n)) return { type: 'lock' };
    const m = n.match(/^(?:add|save|new|create|store|remember)\b(.*)$/);
    if (m) return { type: 'add', name: core(m[1].replace(/\bnew\b/g, '')).join(' ') };
    return { type: 'get' };
  }

  /* ---------- sites (phishing protection) ---------- */
  const TWO_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.pk', 'org.pk', 'edu.pk', 'gov.pk', 'net.pk', 'co.in', 'org.in', 'com.au', 'net.au', 'co.jp', 'com.br', 'co.nz', 'com.sg', 'com.my', 'co.za', 'com.tr', 'com.sa', 'com.mx', 'com.cn', 'com.hk', 'co.kr']);
  function baseDomain(host) {
    host = String(host || '').toLowerCase().replace(/^\.+|\.+$/g, '').replace(/^www\./, '');
    if (/^[\d.]+$/.test(host) || host === 'localhost' || !host.includes('.')) return host;
    const p = host.split('.'), last2 = p.slice(-2).join('.');
    return TWO_LEVEL.has(last2) && p.length >= 3 ? p.slice(-3).join('.') : last2;
  }
  function cleanSite(s) { s = String(s || '').trim(); if (!s) return ''; try { return baseDomain(new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s).hostname); } catch { return ''; } }
  const matchesSite = (e, host) => { const b = baseDomain(host); return !!b && (e.sites || []).some(s => baseDomain(s) === b); };

  /* ---------- page filling (serialized into the page; must be self-contained) ---------- */
  function fillPage(username, password) {
    const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly; };
    const setVal = (el, v) => {
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, v); // native setter so React/Vue/Angular register the change
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const hint = i => [i.name, i.id, i.placeholder, i.getAttribute('aria-label'), i.autocomplete].join(' ').toLowerCase();
    const userish = i => ['text', 'email', 'tel'].includes(i.type) && !/search|captcha|otp|one.?time|2fa|verification|coupon|promo/.test(hint(i));
    const inputs = [...document.querySelectorAll('input')].filter(vis);
    const pw = inputs.find(i => i.type === 'password' && !/new-password/.test(i.autocomplete)) || inputs.find(i => i.type === 'password');
    let user = null;
    if (pw) {
      const scope = inputs.filter(i => userish(i) && (!pw.form || i.form === pw.form) && (i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING));
      const named = scope.filter(i => /user|email|login|phone|account|identifier/.test(hint(i) + ' ' + i.type));
      user = named.pop() || scope.pop() || null; // closest username-like field before the password
    } else {
      user = inputs.find(i => userish(i) && /user|email|login|phone|account|identifier/.test(hint(i) + ' ' + i.type)) || null;
    }
    let didUser = false;
    if (user && username) { setVal(user, username); didUser = true; }
    if (pw) setVal(pw, password);
    (pw || user)?.focus();
    return { user: didUser, pw: !!pw, host: location.hostname };
  }

  return { ITER, b64, unb64, uid, deriveKey, exportKey, importKey, seal, openWithKey, openWithPassword, strength, generate, norm, core, score, rank, intent, baseDomain, cleanSite, matchesSite, fillPage };
})();
if (typeof module !== 'undefined') module.exports = VV;
