'use strict';
{
const $ = s => document.querySelector(s);
const isTab = new URLSearchParams(location.search).has('tab');
const VIEWS = ['vSetup', 'vUnlock', 'vMic', 'vMain', 'vConfirm', 'vEdit', 'vSettings'];
const LANGS = ['en-US', 'en-GB', 'en-IN', 'ur-PK', 'hi-IN', 'ar-SA', 'es-ES', 'fr-FR', 'de-DE'];
const S = { key: null, salt: null, iter: 0, vault: null, tab: null, prefs: null, current: null, editing: null, pending: null };

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colorIdx = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 10; };
const avatar = e => `<div class="av c${colorIdx(e.service)}" aria-hidden="true">${esc((e.service || '?').trim().charAt(0).toUpperCase())}</div>`;
const store = { get: async k => (await chrome.storage.local.get(k))[k], set: (k, v) => chrome.storage.local.set({ [k]: v }), del: k => chrome.storage.local.remove(k) };
function view(id) {
  for (const v of VIEWS) $('#' + v).hidden = v !== id;
  if (id !== 'vMain' && id !== 'vEdit') { const f = document.querySelector(`#${id} input:not([type=checkbox]):not([type=file])`); if (f) setTimeout(() => f.focus(), 40); }
  scrollTo(0, 0);
}
let toastT; function toast(m, ms = 2400) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
const setStatus = (t, heard) => {
  $('#status').textContent = t; $('#mStatus').textContent = t;
  if (heard !== undefined) { $('#heard').textContent = heard; $('#mHeard').textContent = heard; }
};
const setHeard = h => { $('#heard').textContent = h; $('#mHeard').textContent = h; };
function setMini(on) { document.body.classList.toggle('mini', !!on); }
const isMini = () => document.body.classList.contains('mini');
function paintMeter(el, hint, p) { const r = VV.strength(p); el.style.width = r.s * 25 + '%'; el.style.background = ['var(--bad)', 'var(--bad)', 'var(--warn)', 'var(--ok)', 'var(--ok)'][r.s]; if (hint) hint.textContent = p ? `${r.l} · ~${r.bits} bits` : ''; }
async function micState() { try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'prompt'; } }
const savePrefs = () => store.set('prefs', S.prefs);
function sayThen(t, next) {
  let fired = false; const go = () => { if (fired) return; fired = true; if (next) setTimeout(next, 250); };
  if (S.prefs && S.prefs.speak === false) return go();
  chrome.runtime.sendMessage({ type: 'speak', text: t, wait: true }).then(go, go);
  setTimeout(go, 2200 + t.length * 90);
}
let convo = { tries: 0, pick: null }, viaVoice = false;
const resetConvo = () => { convo = { tries: 0, pick: null }; };
const exampleKey = () => (S.vault && S.vault.entries[0] && S.vault.entries[0].keyName) || 'insta';
const listNames = es => es.length === 2 ? `${es[0].service} or ${es[1].service}` : es.slice(0, -1).map(e => e.service).join(', ') + `, or ${es[es.length - 1].service}`;
const ORD_W = [/\b(first|1st)\b/, /\b(second|2nd)\b/, /\b(third|3rd)\b/], ORD_N = [/\b(one|1)\b/, /\b(two|2)\b/, /\b(three|3)\b/];
function ordinalPick(text, cands) { const t = String(text).toLowerCase(); for (const set of [ORD_W, ORD_N]) { const i = set.findIndex(re => re.test(t)); if (i >= 0 && cands[i]) return cands[i]; } return null; }
// ask a follow-up and listen again (voice only, at most twice), staying in the small pill
function askAgain(spoken, status, heard) {
  setStatus(status, heard);
  if (!viaVoice) { setMini(false); say(spoken.replace(/ Say another name\.$| Which account\?$/, '')); return; }
  if (convo.tries >= 2) { resetConvo(); setMini(false); sayThen('Okay. You can also type the name.'); return; }
  convo.tries++;
  sayThen(spoken, () => { if (S.vault && !listening) listen(true); });
}
const say = t => { if (S.prefs && S.prefs.speak !== false) chrome.runtime.sendMessage({ type: 'speak', text: t }).catch(() => { }); };

/* ---------- session (unlocked key lives in RAM-only storage.session) ---------- */
async function saveSession() { await chrome.storage.session.set({ sess: { k: await VV.exportKey(S.key), salt: VV.b64(S.salt), iter: S.iter, last: Date.now() } }); }
let lastTouch = 0;
function touch() {
  const n = Date.now(); if (!S.key || n - lastTouch < 15000) return; lastTouch = n;
  chrome.storage.session.get('sess').then(({ sess }) => { if (sess) { sess.last = n; chrome.storage.session.set({ sess }); } });
}
['pointerdown', 'keydown'].forEach(t => addEventListener(t, touch, { passive: true }));
// Logins saved from a web page (and background sync) write the vault while this window may be open,
// so fold the stored copy in before writing ours: newest edit wins, deletions are kept, nothing is dropped.
// rekeyed: the key just changed (master password change or upgrade), so the stored copy can't be opened with it.
async function persist(rekeyed) {
  if (!rekeyed) {
    const cur = await store.get('vault');
    if (cur) {
      let curData; try { curData = await VV.openWithKey(cur, S.key); }
      catch { await lock(); toast('Your master password was changed on another device. Unlock with the new one.', 5000); throw new Error('vault_changed'); }
      const mine = new Map(S.vault.entries.map(e => [e.id, e]));
      S.vault = VVSync.merge(S.vault, curData);
      // keep this window's own entry objects (the open account and edit form point at them) unless the stored copy is newer
      S.vault.entries = S.vault.entries.map(e => { const o = mine.get(e.id); if (o && (o.updated || 0) >= (e.updated || 0)) { o.used = Math.max(o.used || 0, e.used || 0); return o; } return e; });
    }
  }
  S.vault.updated = Date.now(); await store.set('vault', await VV.seal(S.key, S.salt, S.iter, S.vault)); requestSync();
}
const currentView = () => VIEWS.find(v => !$('#' + v).hidden);
async function lock() {
  try { rec && rec.abort(); } catch { }
  S.key = S.vault = S.current = null; setMini(false);
  await chrome.storage.session.remove('sess');
  $('#list').innerHTML = $('#siteList').innerHTML = $('#answer').innerHTML = '';
  $('#uPw').value = ''; $('#uErr').textContent = '';
  view('vUnlock');
}

/* ---------- rendering ---------- */
function renderSite() {
  const el = $('#site');
  if (!S.tab) { el.innerHTML = isTab ? '<b>Vocal Vault</b>' : '<span>No website open</span>'; return; }
  const secure = S.tab.url.protocol === 'https:';
  el.innerHTML = `<span class="dot ${secure ? '' : 'no'}"></span><b></b>`;
  el.querySelector('b').textContent = S.tab.url.hostname.replace(/^www\./, '');
  el.title = secure ? 'Secure connection' : 'Not secure (http)';
}
function item(e) {
  const weak = VV.strength(e.password).s <= 1, reused = S.vault.entries.some(o => o.id !== e.id && o.password === e.password);
  return `<li class="item" data-id="${esc(e.id)}">${avatar(e)}<div class="meta"><div class="t">${esc(e.service)}${reused ? '<span class="tag">reused</span>' : ''}${weak ? '<span class="tag">weak</span>' : ''}</div><div class="s">“${esc(e.keyName)}”${e.username ? ' · ' + esc(e.username) : ''}</div></div>${S.tab ? '<button class="btn pri small-btn" data-act="fill">Fill</button>' : '<button class="btn small-btn" data-act="copy">Copy</button>'}<button class="btn ghost small-btn" data-act="edit">Edit</button></li>`;
}
function renderLists() {
  const es = S.vault.entries, host = S.tab && S.tab.url.hostname;
  const here = host ? es.filter(e => VV.matchesSite(e, host)) : [];
  $('#siteBox').hidden = !here.length;
  $('#siteList').innerHTML = here.map(item).join('');
  const q = VV.norm($('#search').value);
  const items = es.filter(e => !q || VV.norm([e.service, e.keyName, ...(e.aliases || []), e.username, ...(e.sites || [])].join(' ')).includes(q))
    .sort((a, b) => (b.used || 0) - (a.used || 0) || a.service.localeCompare(b.service));
  $('#count').textContent = es.length ? `· ${es.length}` : '';
  $('#list').innerHTML = items.length ? items.map(item).join('') : `<li class="empty">${es.length ? 'No matches.' : 'No accounts yet. Add one and give it a voice key like “insta”.'}</li>`;
}
function renderAnswer(e, others) {
  S.current = e; const a = $('#answer');
  if (!e) { a.hidden = true; a.innerHTML = ''; return; }
  a.hidden = false;
  a.innerHTML = `<div class="ans-head">${avatar(e)}<div class="meta"><h3></h3><div class="small mute" id="aKey"></div></div>${S.tab ? '<button class="btn pri small-btn" data-act="fill">Fill</button>' : ''}<button class="icon" data-act="close" aria-label="Close">✕</button></div>
  ${e.username ? '<div class="field"><span class="k">Username</span><span class="v" id="aUser"></span><button class="btn small-btn" data-act="cuser">Copy</button></div>' : ''}
  <div class="field"><span class="k">Password</span><span class="v" id="aPw">••••••••••</span><button class="btn small-btn" data-act="reveal">Show</button><button class="btn small-btn" data-act="cpw">Copy</button></div>
  ${others && others.length ? `<div class="field"><span class="k">Not it?</span><span class="v picks">${others.map(o => `<button class="btn small-btn" data-pick="${esc(o.id)}">${esc(o.service)}</button>`).join(' ')}</span></div>` : ''}`;
  a.querySelector('h3').textContent = e.service;
  $('#aKey').textContent = `Say “${e.keyName}”` + ((e.sites || []).length ? ' · ' + e.sites.join(', ') : '');
  if (e.username) $('#aUser').textContent = e.username;
}

/* ---------- voice + commands ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, stopping = false;
async function listen(fromConvo) {
  if (!S.vault) return;
  if (fromConvo !== true) resetConvo();
  if (listening) { stopping = true; try { rec.stop(); } catch { } return; }
  stopping = false;
  if (!SR) { setStatus('Voice not available — type below'); $('#cmd').focus(); return; }
  if ((await micState()) !== 'granted') return askMic();
  rec = new SR(); rec.lang = S.prefs.lang; rec.interimResults = true; rec.maxAlternatives = 4; rec.continuous = false;
  let done = false;
  rec.onstart = () => { listening = true; $('#orb').classList.add('on'); $('#mOrb').classList.add('on'); setStatus('Listening…', convo.pick ? listNames(convo.pick) + '?' : 'Say an account name, like “' + exampleKey() + '”'); };
  rec.onresult = ev => {
    let txt = ''; for (const r of ev.results) txt += r[0].transcript;
    setHeard('“' + txt.trim() + '”');
    const last = ev.results[ev.results.length - 1];
    if (last.isFinal && !done) { done = true; viaVoice = true; handle(txt, [txt, ...[...last].map(x => x.transcript)]); }
  };
  rec.onerror = ev => {
    if (ev.error === 'no-speech') { viaVoice = true; done = true; return askAgain(convo.pick ? `Say ${listNames(convo.pick)}.` : 'I didn’t catch that. Which account?', 'Didn’t hear anything', 'Say an account name, like “' + exampleKey() + '”'); }
    done = true; setMini(false);
    if (ev.error === 'not-allowed') return askMic();
    setStatus({ 'no-speech': 'Didn’t hear anything — tap the mic', 'audio-capture': 'No microphone found', network: 'Speech needs internet — type below', aborted: 'Say a key name' }[ev.error] || 'Voice error: ' + ev.error);
  };
  rec.onend = () => {
    listening = false; $('#orb').classList.remove('on'); $('#mOrb').classList.remove('on');
    if (!done && stopping) { done = true; setStatus('Stopped. Tap the mic to try again.'); }
    if (!done) { done = true; viaVoice = true; askAgain('I didn’t catch that. Which account?', 'Didn’t hear anything', 'Say an account name, like “' + exampleKey() + '”'); }
  };
  try { rec.start(); } catch { setStatus('Couldn’t start the microphone'); }
}
function askMic() {
  setMini(false); $('#bMicEnable').hidden = false;
  setStatus('Microphone not enabled yet');
  if (isTab) view('vMic');
}
async function handle(text, alts) {
  alts = [...new Set((alts && alts.length ? alts : [text]).map(s => String(s).trim()).filter(Boolean))];
  const host = S.tab && S.tab.url.hostname;
  // answering "Did you mean A or B?"
  if (convo.pick) {
    const cands = convo.pick; let pick = ordinalPick(text, cands);
    if (!pick) { const r = cands.map(e => ({ e, s: Math.max(...alts.map(q => VV.score(q, e))) })).sort((a, b) => b.s - a.s); if (r[0] && r[0].s >= .45 && (!r[1] || r[0].s - r[1].s > .05)) pick = r[0].e; }
    if (pick) { resetConvo(); return S.tab ? tryFill(pick) : (setMini(false), setStatus(`Found ${pick.service}`), say(`Found ${pick.service}.`), renderAnswer(pick)); }
    return askAgain(`Say ${listNames(cands)}.`, 'Which one?', listNames(cands) + '?');
  }
  const it = VV.intent(text);
  if (it.type === 'lock') { resetConvo(); return lock(); }
  if (it.type === 'add') { resetConvo(); setMini(false); return openEdit(null, it.name); }
  if (!S.vault.entries.length) { resetConvo(); setMini(false); setStatus('Vault is empty — add an account'); say('Your vault is empty. Add an account first.'); return; }
  if (!VV.core(text).length) return askAgain(`Which account? Say its name, like ${exampleKey()}.`, 'Which account?', 'Say a name, like “' + exampleKey() + '”');
  const r = VV.rank(S.vault.entries, alts, host);
  if (!r.length) { const w = VV.core(text).join(' '); renderAnswer(null); return askAgain(`I couldn't find ${w}. Say another name.`, `No match for “${w}”`, 'Say another name'); }
  const top = r[0], close = r.slice(1, 3).filter(x => top.s - x.s < .06).map(x => x.e);
  if (close.length) { convo.pick = [top.e, ...close]; return askAgain(`Did you mean ${listNames(convo.pick)}?`, 'Which one?', listNames(convo.pick) + '?'); }
  resetConvo();
  const others = r.slice(1, 4).filter(x => top.s - x.s < .12).map(x => x.e);
  if (S.tab) return tryFill(top.e);
  setMini(false);
  setStatus(`Found ${top.e.service}`); say(`Found ${top.e.service}.`);
  renderAnswer(top.e, others);
}

/* ---------- autofill with phishing checks ---------- */
function confirmBox({ title, text, yes, danger, e, onYes }) {
  setMini(false); S.pending = { e, onYes };
  $('#cTitle').textContent = title; $('#cText').textContent = text;
  const y = $('#cYes'); y.textContent = yes; y.className = 'btn wide ' + (danger ? 'danger' : 'pri');
  view('vConfirm');
}
async function tryFill(e) {
  if (!S.tab) { renderAnswer(e); return; }
  const u = S.tab.url, local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !local) { say('Careful. This page is not secure.'); return confirmBox({ title: 'This page isn’t secure', text: `${u.hostname} doesn’t use https, so anything typed here can be read by others on the network.`, yes: 'Fill anyway', danger: true, e, onYes: () => checkSiteAndFill(e) }); }
  return checkSiteAndFill(e);
}
async function checkSiteAndFill(e) {
  const host = S.tab.url.hostname, base = VV.baseDomain(host);
  if (VV.matchesSite(e, host)) return doFill(e);
  if (!(e.sites || []).length) { say(`Use ${e.service} on this site?`); return confirmBox({ title: `Use ${e.service} on ${base}?`, text: `Vocal Vault will remember ${base} for ${e.service}. Next time it fills instantly here — and warns you on look-alike sites.`, yes: 'Link site & fill', e, onYes: async () => { e.sites = [base]; e.updated = Date.now(); await persist(); return doFill(e); } }); }
  say('Careful. This might be a fake site.');
  return confirmBox({ title: 'This might be a fake site', text: `You’re on ${base}, but ${e.service} is saved for ${e.sites.join(', ')}. Fake login pages copy the look of real ones. Only continue if you’re sure ${base} belongs to ${e.service}.`, yes: `Fill and trust ${base}`, danger: true, e, onYes: async () => { e.sites = [...e.sites, base]; e.updated = Date.now(); await persist(); return doFill(e); } });
}
async function doFill(e) {
  view('vMain');
  const args = [e.username || '', e.password];
  let res = null;
  try { res = await chrome.scripting.executeScript({ target: { tabId: S.tab.id, allFrames: true }, func: VV.fillPage, args }); }
  catch { try { res = await chrome.scripting.executeScript({ target: { tabId: S.tab.id }, func: VV.fillPage, args }); } catch { } }
  const out = (res || []).map(x => x && x.result).filter(Boolean);
  const hit = out.find(x => x.pw) || out.find(x => x.user);
  if (!hit) { setMini(false); setStatus('No login form on this page'); renderAnswer(e); say(`Found ${e.service}, but there's no login form here.`); return; }
  e.used = Date.now(); try { await persist(); } catch { }
  renderLists();
  $('#mOrb').classList.add('done');
  say(hit.pw ? `${e.service} password filled.` : `${e.service} username filled. On the password step, press the shortcut again.`);
  setStatus(hit.pw ? `Filled ${e.service} ✓` : 'Username filled ✓', hit.pw ? '' : 'Press Alt+Shift+V again on the password step');
  setTimeout(() => window.close(), hit.pw ? 650 : 2200);
}
async function copy(text, label) {
  try { await navigator.clipboard.writeText(text); } catch { toast('Copy was blocked'); return; }
  chrome.runtime.sendMessage({ type: 'clip-copied' }).catch(() => { });
  toast(`${label} — clears in 30s`);
}

/* ---------- entry editor ---------- */
function openEdit(e, preName) {
  S.editing = e;
  $('#eTitle').textContent = e ? 'Edit account' : 'Add account';
  const pretty = preName ? preName.replace(/\b\w/g, c => c.toUpperCase()) : '';
  $('#eService').value = e ? e.service : pretty;
  $('#eKey').value = e ? e.keyName : (preName || '');
  $('#eAliases').value = e ? (e.aliases || []).join(', ') : '';
  $('#eSites').value = e ? (e.sites || []).join(', ') : (S.tab ? VV.baseDomain(S.tab.url.hostname) : '');
  $('#eUser').value = e ? e.username || '' : '';
  $('#ePw').value = e ? e.password : ''; $('#ePw').type = 'password'; $('#eShow').textContent = 'Show';
  $('#eNotes').value = e ? e.notes || '' : '';
  $('#eErr').textContent = ''; $('#eDel').hidden = !e; $('#eDel').textContent = 'Delete'; delete $('#eDel').dataset.armed;
  paintMeter($('#eMeter'), $('#eHint'), $('#ePw').value);
  view('vEdit');
  (e || preName ? $('#eUser') : $('#eService')).focus();
}
$('#ePw').addEventListener('input', () => paintMeter($('#eMeter'), $('#eHint'), $('#ePw').value));
$('#eShow').onclick = () => { const p = $('#ePw'); p.type = p.type === 'password' ? 'text' : 'password'; $('#eShow').textContent = p.type === 'password' ? 'Show' : 'Hide'; };
$('#eGen').onclick = () => { $('#ePw').value = VV.generate(20); $('#ePw').type = 'text'; $('#eShow').textContent = 'Hide'; paintMeter($('#eMeter'), $('#eHint'), $('#ePw').value); };
$('#eCancel').onclick = () => view('vMain');
$('#eDel').onclick = async () => {
  const b = $('#eDel'); if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; return; }
  S.vault.entries = S.vault.entries.filter(x => x.id !== S.editing.id);
  S.vault.deleted = { ...(S.vault.deleted || {}), [S.editing.id]: Date.now() }; // so other devices delete it too
  await persist();
  if (S.current && S.current.id === S.editing.id) renderAnswer(null);
  renderLists(); view('vMain'); toast('Deleted');
};
$('#fEntry').addEventListener('submit', async ev => {
  ev.preventDefault();
  const service = $('#eService').value.trim(), keyName = $('#eKey').value.trim(), password = $('#ePw').value;
  const aliases = [...new Set($('#eAliases').value.split(',').map(s => s.trim()).filter(Boolean))];
  const sites = [...new Set($('#eSites').value.split(',').map(VV.cleanSite).filter(Boolean))];
  if (!service || !keyName || !password) { $('#eErr').textContent = 'Account, voice key and password are required.'; return; }
  if (!VV.core(keyName).length) { $('#eErr').textContent = 'Use a real word as the voice key, like “insta”.'; return; }
  const mine = [keyName, ...aliases].map(VV.norm);
  for (const o of S.vault.entries) {
    if (S.editing && o.id === S.editing.id) continue;
    const c = mine.find(n => [o.keyName, ...(o.aliases || [])].map(VV.norm).includes(n));
    if (c) { $('#eErr').textContent = `“${c}” is already the voice key for ${o.service}.`; return; }
  }
  const now = Date.now(), data = { service, keyName, aliases, sites, username: $('#eUser').value.trim(), password, notes: $('#eNotes').value, updated: now };
  if (S.editing) Object.assign(S.editing, data); else S.vault.entries.push({ id: VV.uid(), created: now, ...data });
  try { await persist(); } catch { $('#eErr').textContent = 'Could not save.'; return; }
  renderLists(); if (S.current && S.editing && S.current.id === S.editing.id) renderAnswer(S.editing);
  view('vMain'); setStatus(`Saved. Say “${keyName}” to use it.`, '');
});

/* ---------- main-view events ---------- */
function onEntryClick(ev) {
  const li = ev.target.closest('.item'); if (!li) return;
  const e = S.vault.entries.find(x => x.id === li.dataset.id); if (!e) return;
  const act = ev.target.closest('button')?.dataset.act;
  if (act === 'edit') return openEdit(e);
  if (act === 'copy') return copy(e.password, `${e.service} password copied`);
  if (S.tab) return tryFill(e);
  renderAnswer(e);
}
$('#list').addEventListener('click', onEntryClick);
$('#siteList').addEventListener('click', onEntryClick);
$('#answer').addEventListener('click', ev => {
  const b = ev.target.closest('button'); const e = S.current; if (!b || !e) return;
  if (b.dataset.pick) { const p = S.vault.entries.find(x => x.id === b.dataset.pick); if (p) { if (S.tab) tryFill(p); else renderAnswer(p); } return; }
  const act = b.dataset.act;
  if (act === 'close') renderAnswer(null);
  if (act === 'fill') tryFill(e);
  if (act === 'cpw') copy(e.password, `${e.service} password copied`);
  if (act === 'cuser') copy(e.username, 'Username copied');
  if (act === 'reveal') { const v = $('#aPw'), on = b.textContent === 'Show'; v.textContent = on ? e.password : '••••••••••'; b.textContent = on ? 'Hide' : 'Show'; }
});
$('#search').addEventListener('input', renderLists);
$('#orb').onclick = listen;
$('#mOrb').onclick = listen;
$('#bMore').onclick = () => { try { rec && rec.abort(); } catch { } setMini(false); $('#cmd').focus(); };
$('#bAdd').onclick = () => openEdit(null);
$('#bLock').onclick = lock;
$('#bMicEnable').onclick = () => { if (isTab) view('vMic'); else { chrome.tabs.create({ url: 'popup.html?tab=1#mic' }); window.close(); } };
$('#fCmd').addEventListener('submit', ev => { ev.preventDefault(); const v = $('#cmd').value.trim(); if (!v) return; viaVoice = false; setHeard('“' + v + '”'); $('#cmd').value = ''; handle(v); });
$('#cYes').onclick = async () => { const p = S.pending; S.pending = null; if (p) await p.onYes(); };
$('#cCopy').onclick = () => { const p = S.pending; S.pending = null; view('vMain'); if (p) { renderAnswer(p.e); copy(p.e.password, `${p.e.service} password copied`); } };
$('#cNo').onclick = () => { S.pending = null; view('vMain'); setStatus('Cancelled', ''); };

/* ---------- microphone permission (tab) ---------- */
$('#bMicAllow').onclick = async () => {
  $('#micErr').textContent = '';
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop());
    $('#bMicAllow').hidden = true; $('#micDone').hidden = false;
  } catch (err) {
    $('#micErr').textContent = err && err.name === 'NotAllowedError' ? 'Blocked. Click the icon at the left of the address bar, set Microphone to Allow, then try again.' : 'No microphone found. Plug one in and try again.';
  }
};
$('#bMicContinue').onclick = () => { history.replaceState(null, '', location.pathname + location.search); enterMain(); };

/* ---------- setup / unlock ---------- */
const failState = async () => (await store.get('fail')) || { n: 0, until: 0 };
$('#sPw').addEventListener('input', () => paintMeter($('#sMeter'), $('#sHint'), $('#sPw').value));
$('#fSetup').addEventListener('submit', async ev => {
  ev.preventDefault(); const a = $('#sPw').value, b = $('#sPw2').value;
  if (a.length < 10) { $('#sErr').textContent = 'Use at least 10 characters.'; return; }
  if (VV.strength(a).s < 2) { $('#sErr').textContent = 'Too easy to guess. Add words, numbers or symbols.'; return; }
  if (a !== b) { $('#sErr').textContent = 'The passwords don’t match.'; return; }
  $('#sBtn').disabled = true; $('#sBtn').textContent = 'Creating…';
  try {
    S.salt = crypto.getRandomValues(new Uint8Array(16)); S.iter = VV.ITER; S.key = await VV.deriveKey(a, S.salt, S.iter);
    S.vault = { entries: [], created: Date.now() }; await persist(); await saveSession();
    $('#sPw').value = $('#sPw2').value = '';
    if (isTab) { view('vMic'); } else await enterMain();
  } catch { $('#sErr').textContent = 'Could not create the vault.'; }
  finally { $('#sBtn').disabled = false; $('#sBtn').textContent = 'Create vault'; }
});
$('#fUnlock').addEventListener('submit', async ev => {
  ev.preventDefault(); const f = await failState();
  if (Date.now() < f.until) { $('#uErr').textContent = `Too many attempts. Wait ${Math.ceil((f.until - Date.now()) / 1000)}s.`; return; }
  const pw = $('#uPw').value; $('#uBtn').disabled = true; $('#uBtn').textContent = 'Unlocking…';
  try {
    const r = await VV.openWithPassword(await store.get('vault'), pw);
    Object.assign(S, { key: r.key, salt: r.salt, iter: r.iter, vault: r.data });
    if (S.iter < VV.ITER) { S.salt = crypto.getRandomValues(new Uint8Array(16)); S.iter = VV.ITER; S.key = await VV.deriveKey(pw, S.salt, S.iter); await persist(true); }
    await store.set('fail', { n: 0, until: 0 }); await store.del('notice'); await saveSession();
    $('#uPw').value = ''; await enterMain();
  } catch (err) {
    if (err.message === 'password') {
      const n = f.n + 1, until = n >= 3 ? Date.now() + Math.min(300000, 5000 * 2 ** (n - 3)) : 0;
      await store.set('fail', { n, until });
      $('#uErr').textContent = 'Wrong master password.' + (until ? ` Wait ${Math.round((until - Date.now()) / 1000)}s.` : '');
    } else $('#uErr').textContent = 'Vault data is damaged. Erase it and restore a backup.';
  } finally { $('#uBtn').disabled = false; $('#uBtn').textContent = 'Unlock'; }
});

/* ---------- import / export ---------- */
function pickFile() { return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json'; i.onchange = () => res(i.files[0] || null); i.click(); }); }
document.addEventListener('click', async ev => {
  if (!ev.target.closest('[data-import]')) return;
  if (!isTab) { chrome.tabs.create({ url: 'popup.html?tab=1#import' }); window.close(); return; }
  if (S.vault) { openSettings(true); return; }
  const f = await pickFile(); if (!f) return;
  try {
    const txt = await f.text(), blob = JSON.parse(txt);
    if (blob.app !== 'vocal-vault' || !blob.ct) throw 0;
    await store.set('vault', blob); toast('Backup restored'); $('#uErr').textContent = ''; view('vUnlock');
    $('#uErr').textContent = 'Unlock with the master password this backup was made with.';
  } catch { $('#sErr').textContent = 'That file isn’t a Vocal Vault backup.'; }
});
$('#bExport').onclick = async () => {
  const blob = await store.get('vault'); if (!blob) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(blob)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `vocal-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Backup downloaded');
};
$('#bImport').onclick = async () => {
  const f = $('#iFile').files[0]; if (!f) { $('#iErr').textContent = 'Choose a backup file first.'; return; }
  $('#bImport').disabled = true;
  try {
    const r = await VV.openWithPassword(JSON.parse(await f.text()), $('#iPw').value);
    let added = 0, updated = 0;
    for (const e of r.data.entries) {
      const mine = S.vault.entries.find(x => x.id === e.id);
      if (!mine) { S.vault.entries.push(e); added++; } else if ((e.updated || 0) > (mine.updated || 0)) { Object.assign(mine, e); updated++; }
    }
    await persist(); renderLists(); $('#iErr').textContent = ''; $('#iPw').value = ''; $('#iFile').value = '';
    toast(`Merged: ${added} added, ${updated} updated`);
  } catch (err) { $('#iErr').textContent = err.message === 'password' ? 'Wrong password for that backup.' : 'That file isn’t a valid Vocal Vault backup.'; }
  finally { $('#bImport').disabled = false; }
};


/* ---------- account & sync ---------- */
const getAccount = () => store.get('account');
const ERR = { bad_login: 'Wrong email or master password.', offline: 'No internet connection.', rate_limited: 'Too many attempts. Wait a minute and try again.', password: 'That master password doesn’t open this account’s vault.', exists: 'An account with this email already exists — use Sign in.',
  exists_other_pw: 'This email already has an account with a different master password. Sign in with that account instead, or use another email.',
  other_account: 'This vault belongs to a different account. Sign in with that account, or erase this vault first (Settings → Erase vault).',
  account_gone: 'That account no longer exists.', expired: 'Your session ended. Sign out and sign in again.', signed_out: 'Your sign-in ended. Sign in again to sync.' };
const SITE_APP = VVSync.SITE + '/app/';
const fmtDay = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
// The account was deleted (maybe on another device): unlink it but keep this browser's passwords.
async function unlinkGone() { await store.del('account'); await store.del('owner'); await store.del('syncState'); renderAccount(); toast('That account no longer exists, so you’re signed out. Your passwords here are still here.', 5000); }
// Signing out or erasing removes everything from this browser.
async function wipeLocal() {
  for (const k of ['vault', 'fail', 'account', 'syncState', 'owner', 'notice']) await store.del(k);
  await chrome.storage.session.remove('sess'); S.key = S.vault = S.current = null; view('vSetup');
}
// Keep the recovery code (made on the website) working after a master password change here.
async function rewrapRecovery(sess, oldKey, oldSaltB64, newKey, newSaltB64) {
  const s = await VVSync.getRecovery(sess); if (!s || s.salt !== oldSaltB64) return;
  const rawR = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: VV.unb64(s.wr.iv) }, oldKey, VV.unb64(s.wr.ct)));
  const R = await crypto.subtle.importKey('raw', rawR, { name: 'AES-GCM' }, false, ['encrypt']);
  const rawK = new Uint8Array(await crypto.subtle.exportKey('raw', newKey));
  const enc = async (k, b) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv: VV.b64(iv), ct: VV.b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, b)) }; };
  await VVSync.setRecovery(sess, { salt: newSaltB64, wk: await enc(R, rawK), wr: await enc(newKey, rawR), ver: s.ver });
}
const errMsg = e => ERR[e && (e.code || e.message)] || (e && e.message) || 'Something went wrong.';
async function requestSync() {
  if (!(await getAccount())) return null;
  let r; try { r = await chrome.runtime.sendMessage({ type: 'sync' }); } catch { return null; }
  if (r && r.changed && S.key) await reloadVault();
  if (r && r.pwChanged) { await lock(); $('#uErr').textContent = 'Your master password was changed on another device. Enter the new one.'; }
  if (currentView() === 'vSettings') renderAccount();
  return r;
}
async function reloadVault() {
  if (!['vMain', 'vSettings'].includes(currentView())) return; // never swap data under an open editor
  try { S.vault = await VV.openWithKey(await store.get('vault'), S.key); renderLists(); } catch { }
}
const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
async function freshAccount() { const a = await getAccount(); if (!a) return null; const f = await VVSync.fresh(a); if (f !== a) await store.set('account', f); return f; }
async function renderAccount() {
  const acc = await getAccount();
  $('#acctOut').hidden = !!acc; $('#acctIn').hidden = !acc;
  if (!acc) return;
  $('#aWho').textContent = acc.email;
  const st = (await store.get('syncState')) || {};
  $('#aSync').textContent = !st.at ? 'Not synced yet.' : st.ok ? `Synced ${ago(st.at)}.` : st.planRequired ? 'Sync paused: your free trial has ended. Your passwords stay on this device.' : `Last sync failed (${ago(st.at)}): ${errMsg(st)}`;
  try {
    const s = await VVSync.status(await freshAccount());
    if (s === null) { await unlinkGone(); return; }
    const p = VVSync.describePlan(s);
    $('#aPlan').textContent = s.delete_after ? `Account scheduled for deletion on ${fmtDay(new Date(s.delete_after))}. Open the website to cancel.` : p.label;
    $('#bUpgrade').hidden = !p.upgrade || !!s.delete_after; $('#bManage').hidden = !p.manage;
  } catch (e) { if (e.code === 'account_gone') { await unlinkGone(); return; } if (e.code === 'signed_out') { await store.del('account'); renderAccount(); return; } $('#aPlan').textContent = e.code === 'offline' ? 'Offline' : ''; }
}
async function connectAccount(create) {
  const email = $('#aEmail').value.trim(), pw = $('#acctPw').value, err = $('#aErr');
  err.textContent = '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = 'Enter a valid email.'; return; }
  if (!pw) { err.textContent = 'Enter your master password.'; return; }
  const owner = (await store.get('owner')) || null;
  let samePw = true; try { await VV.openWithPassword(await store.get('vault'), pw); } catch { samePw = false; }
  if (create && !samePw) { err.textContent = 'That isn’t this vault’s master password. Your account must use the same one.'; return; }
  // only merge this browser's passwords into an account if they're yours (same master password, or this vault was linked to it)
  const n = S.vault.entries.length;
  if (!create && n && !samePw && !owner) { err.textContent = `This browser already has ${n} saved password${n === 1 ? '' : 's'} under a different master password, so they can’t go into that account. Download a backup, then Erase vault, and sign in again.`; return; }
  const btns = [$('#bCreate'), $('#bSignIn')]; btns.forEach(b => b.disabled = true);
  const label = (create ? $('#bCreate') : $('#bSignIn')).textContent; (create ? $('#bCreate') : $('#bSignIn')).textContent = 'Working…';
  try {
    const r = await VVSync.connect({ email, masterPw: pw, create, local: { key: S.key, salt: S.salt, iter: S.iter, data: S.vault }, owner });
    Object.assign(S, { key: r.key, salt: r.salt, iter: r.iter, vault: r.data });
    await store.set('vault', r.blob); await store.set('account', r.session); await store.set('owner', VVSync.uidOf(r.session)); await store.del('syncState'); await saveSession();
    $('#acctPw').value = ''; renderLists();
    toast(r.created ? 'Account created — your 14-day Pro trial has started' : samePw ? 'Signed in — vault synced' : 'Signed in. This browser now opens with that account’s master password.', 5000);
    await requestSync(); renderAccount();
  } catch (e) { err.textContent = errMsg(e); }
  finally { btns.forEach(b => b.disabled = false); (create ? $('#bCreate') : $('#bSignIn')).textContent = label; }
}
$('#bCreate').onclick = () => connectAccount(true);
$('#bUpgrade').onclick = async () => { try { chrome.tabs.create({ url: VVSync.upgradeUrl(await freshAccount()) }); } catch (e) { toast(errMsg(e)); } };
$('#bManage').onclick = async () => {
  const b = $('#bManage'); b.disabled = true; b.textContent = 'Opening…';
  try { chrome.tabs.create({ url: await VVSync.portalUrl(await freshAccount()) }); }
  catch (e) { toast(e.code === 'no_subscription' ? 'No subscription found yet. It can take a minute after paying.' : e.code === 'billing_not_configured' ? 'Billing isn’t switched on yet.' : errMsg(e)); }
  finally { b.disabled = false; b.textContent = 'Manage subscription'; }
};
$('#bSignIn').onclick = () => connectAccount(false);
$('#bSyncNow').onclick = async () => { $('#aSync').textContent = 'Syncing…'; const r = await requestSync(); if (r && r.error) toast(errMsg(r)); renderAccount(); };
const resetSignOut = () => { const b = $('#bSignOut'); delete b.dataset.armed; b.disabled = false; b.textContent = 'Sign out'; };
$('#bSignOut').onclick = async () => {
  const b = $('#bSignOut');
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap to confirm'; toast('Signing out removes your passwords from this browser. They stay in your account, so signing in brings them back.', 5000); return; }
  if (b.dataset.armed === '1') {
    b.disabled = true; b.textContent = 'Saving…'; const r = await requestSync(); b.disabled = false;
    if (!r || r.error || r.planRequired) { b.dataset.armed = '2'; b.textContent = 'Sign out anyway'; toast(r && r.planRequired ? 'Sync is paused, so recent changes aren’t in the cloud. Download a backup first if you need them.' : 'Couldn’t save to the cloud. Download a backup first if you need recent changes.', 6000); return; }
  }
  b.disabled = true; b.textContent = 'Signing out…';
  const a = await getAccount(); if (a) await Promise.race([VVSync.signOut(a), new Promise(res => setTimeout(res, 1500))]);
  await wipeLocal(); resetSignOut(); toast('Signed out. Your passwords were removed from this browser.', 4000);
};
$('#bDelAcct').onclick = () => chrome.tabs.create({ url: SITE_APP });
// new device: sign in and pull the vault down
$('#bShowSignIn').onclick = () => { $('#fSetupIn').hidden = false; $('#fSetup').hidden = true; $('#bShowSignIn').hidden = true; $('#siEmail').focus(); };
$('#fSetupIn').addEventListener('submit', async ev => {
  ev.preventDefault(); const email = $('#siEmail').value.trim(), pw = $('#siPw').value; $('#siErr').textContent = '';
  $('#siBtn').disabled = true; $('#siBtn').textContent = 'Signing in…';
  try {
    const r = await VVSync.connect({ email, masterPw: pw, create: false, local: null });
    Object.assign(S, { key: r.key, salt: r.salt, iter: r.iter, vault: r.data });
    await store.set('vault', r.blob); await store.set('account', r.session); await store.set('owner', VVSync.uidOf(r.session)); await saveSession();
    $('#siPw').value = '';
    if (isTab) view('vMic'); else await enterMain();
    toast(`Signed in — ${r.data.entries.length} account${r.data.entries.length === 1 ? '' : 's'} downloaded`);
  } catch (e) { $('#siErr').textContent = errMsg(e); }
  finally { $('#siBtn').disabled = false; $('#siBtn').textContent = 'Sign in and download my vault'; }
});

/* ---------- settings ---------- */
function openSettings(openBackup) {
  chrome.permissions.contains({ origins: ['https://*/*'] }).then(v => $('#pSave').checked = v);
  $('#pListen').checked = S.prefs.listen; $('#pSpeak').checked = S.prefs.speak !== false; $('#pLock').value = String(S.prefs.lock); $('#pLang').value = S.prefs.lang;
  $('#importBox').hidden = !isTab; $('#bImportTab').hidden = isTab;
  for (const id of ['#cErr', '#iErr']) $(id).textContent = '';
  if (openBackup) document.querySelectorAll('#vSettings details')[1].open = true;
  $('#aErr').textContent = ''; renderAccount();
  view('vSettings');
}
$('#bSettings').onclick = () => openSettings(false);
$('#bSetBack').onclick = () => { resetSignOut(); renderLists(); view('vMain'); };
$('#pListen').onchange = e => { S.prefs.listen = e.target.checked; savePrefs(); };
$('#pSpeak').onchange = e => { S.prefs.speak = e.target.checked; savePrefs(); if (e.target.checked) say('Spoken replies are on.'); };
const SAVE_ORIGINS = { origins: ['https://*/*'] };
$('#pSave').onchange = async e => {
  if (e.target.checked) { try { e.target.checked = await chrome.permissions.request(SAVE_ORIGINS); } catch { e.target.checked = false; } }
  else { await chrome.permissions.remove(SAVE_ORIGINS).catch(() => { }); }
};
$('#bCapOn').onclick = async () => { let ok = false; try { ok = await chrome.permissions.request(SAVE_ORIGINS); } catch { } if (ok) { $('#bCapOn').hidden = true; $('#capOnDone').hidden = false; } };
$('#pLock').onchange = e => { S.prefs.lock = +e.target.value; savePrefs(); };
$('#pLang').onchange = e => { S.prefs.lang = e.target.value; savePrefs(); };
$('#bShortcut').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
$('#fChange').addEventListener('submit', async ev => {
  ev.preventDefault(); const o = $('#cOld').value, n = $('#cNew').value, n2 = $('#cNew2').value;
  if (n.length < 10 || VV.strength(n).s < 2) { $('#cErr').textContent = 'New password is too weak (10+ characters, mix it up).'; return; }
  if (n !== n2) { $('#cErr').textContent = 'New passwords don’t match.'; return; }
  try { await VV.openWithPassword(await store.get('vault'), o); } catch { $('#cErr').textContent = 'Current master password is wrong.'; return; }
  const acc = await getAccount();
  const salt = crypto.getRandomValues(new Uint8Array(16)), key = await VV.deriveKey(n, salt, VV.ITER);
  if (acc) {
    // cloud first, then account password; roll the cloud back if the second step fails
    try {
      const sess = await freshAccount(), remote = await VVSync.getVault(sess);
      let data = S.vault, expected = 0;
      if (remote) { data = VVSync.merge(S.vault, await VV.openWithKey(remote.blob, S.key)); expected = remote.version; }
      const blob = await VV.seal(key, salt, VV.ITER, data);
      const v = await VVSync.saveVault(sess, blob, expected);
      try { await VVSync.setPassword(sess, await VVSync.authHash(n, acc.email)); }
      catch (e) { if (remote) await VVSync.saveVault(sess, remote.blob, v).catch(() => { }); throw e; }
      try { await rewrapRecovery(sess, S.key, VV.b64(S.salt), key, VV.b64(salt)); } catch { }
      S.vault = data;
    } catch (e) { $('#cErr').textContent = e.code === 'plan_required' ? 'Sync is paused, so the password can’t be changed on your account. Sign out first, or upgrade.' : errMsg(e); return; }
  }
  S.salt = salt; S.iter = VV.ITER; S.key = key;
  await persist(true); await saveSession();
  for (const id of ['#cOld', '#cNew', '#cNew2']) $(id).value = '';
  $('#cErr').textContent = ''; toast(acc ? 'Master password changed on all devices' : 'Master password changed — download a fresh backup');
});
$('#bWipe').onclick = async () => {
  if ($('#wConfirm').value.trim().toUpperCase() !== 'ERASE') { toast('Type ERASE to confirm'); return; }
  $('#wConfirm').value = ''; await wipeLocal(); toast('Vault erased. Nothing is left in this browser.');
};

/* ---------- boot ---------- */
function setCompact(on) {
  // popup opens compact: only the mic + this site's accounts. The full list stays hidden from onlookers until asked for.
  const empty = !S.vault.entries.length, compact = on && !isTab && !empty;
  $('#allBox').hidden = compact; $('#bShowAll').hidden = !compact;
  $('#bShowAll').textContent = `Show all accounts (${S.vault.entries.length})`;
}
$('#bShowAll').onclick = () => { setCompact(false); $('#search').focus(); };
$('#uOpenSite').onclick = () => chrome.tabs.create({ url: SITE_APP });
async function enterMain() {
  setMini(!isTab && S.prefs.listen && SR && S.vault.entries.length && location.hash === ''); // open straight into the pill, no flash
  renderSite(); renderLists(); renderAnswer(null); setStatus(isMini() ? 'Listening…' : 'Say a key name', ''); setCompact(true);
  view('vMain');
  const h = location.hash.slice(1);
  if (isTab && h === 'mic') { view('vMic'); return; }
  if (isTab && h === 'import') { history.replaceState(null, '', location.pathname + location.search); openSettings(true); return; }
  requestSync();
  const mic = await micState();
  $('#bMicEnable').hidden = mic === 'granted' || !SR;
  if (mic !== 'granted') { setMini(false); setStatus(SR ? 'Enable the microphone to talk' : 'Type a key name below'); }
  else if (S.prefs.listen && !isTab && S.vault.entries.length && SR) { setMini(true); listen(); }
}
(async function boot() {
  if (isTab) document.body.classList.add('tab');
  $('#ver').textContent = 'v' + chrome.runtime.getManifest().version;
  const navLang = LANGS.find(l => l === navigator.language) || LANGS.find(l => l.slice(0, 2) === (navigator.language || '').slice(0, 2)) || 'en-US';
  S.prefs = Object.assign({ lock: 15, listen: true, lang: navLang }, (await store.get('prefs')) || {});
  if (!isTab) { try { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); if (t && t.url && /^https?:/.test(t.url)) S.tab = { id: t.id, url: new URL(t.url) }; } catch { } }
  { const a = await store.get('account'); if (a && !(await store.get('owner'))) { const u = VVSync.uidOf(a); if (u) await store.set('owner', u); } }
  const blob = await store.get('vault');
  if (!blob) { $('#welcomeLead').hidden = location.hash !== '#welcome'; view('vSetup'); return; }
  const { sess } = await chrome.storage.session.get('sess');
  if (sess && Date.now() - sess.last < S.prefs.lock * 60000) {
    try { S.key = await VV.importKey(sess.k); S.salt = VV.unb64(sess.salt); S.iter = sess.iter; S.vault = await VV.openWithKey(blob, S.key); await saveSession(); await enterMain(); return; } catch { }
  }
  await chrome.storage.session.remove('sess');
  view('vUnlock');
  if ((await store.get('notice')) === 'pwchanged') $('#uErr').textContent = 'Your master password was changed on another device. Enter the new one.';
})();
}
