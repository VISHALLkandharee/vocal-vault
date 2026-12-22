// The account list and the answer card.
import { colorIndex, initial, norm, strength, type Entry } from '@core';
import { copy } from './clipboard';
import { $, esc, hide } from './dom';
import { openEntry } from './entry';
import { prefs } from './prefs';
import { spell, say } from './speech';
import { S } from './state';
import { getAccount, KEYS, read } from './storage';

const COLORS = ['#e4572e', '#2e86ab', '#7b2cbf', '#1b998b', '#c2410c', '#4361ee', '#b5179e', '#2a9d8f', '#d00000', '#3a5a40'];
const DOTS = '••••••••••••';

const avatar = (e: Entry) => `<div class="av" style="background:${COLORS[colorIndex(e.service)]}" aria-hidden="true">${esc(initial(e.service))}</div>`;
const reuseCount = (e: Entry) => S.vault!.entries.filter((o) => o.id !== e.id && o.password === e.password).length;

/** Vaults with no account live only in this browser: remind (at most weekly) to keep a backup or link an account. */
export function renderLocalNote() {
  const week = 7 * 864e5;
  const quietSince = (k: typeof KEYS.backupAt | typeof KEYS.noteLater) => Date.now() - (Number(read(k)) || 0) > week;
  hide('localNote', !(S.vault && !getAccount() && S.vault.entries.length && quietSince(KEYS.backupAt) && quietSince(KEYS.noteLater)));
}

function row(e: Entry) {
  const tags = (reuseCount(e) ? '<span class="tag w">reused</span>' : '') + (strength(e.password).s <= 1 ? '<span class="tag w">weak</span>' : '');
  return `<li class="item" data-id="${esc(e.id)}">${avatar(e)}<div class="meta"><div class="t">${esc(e.service)}${tags}</div><div class="s">Say “${esc(e.keyName)}”${e.username ? ' · ' + esc(e.username) : ''}</div></div><button class="btn" data-act="copy">Copy</button><button class="btn ghost" data-act="edit" aria-label="Edit ${esc(e.service)}">Edit</button></li>`;
}

export function renderList() {
  if (!S.vault) return;
  renderLocalNote();
  const all = S.vault.entries;
  const q = norm($('search').value);
  const items = all
    .filter((e) => !q || norm([e.service, e.keyName, ...(e.aliases || []), e.username].join(' ')).includes(q))
    .sort((a, b) => a.service.localeCompare(b.service));
  $('count').textContent = all.length ? `· ${all.length}` : '';
  $('list').innerHTML = items.length
    ? items.map(row).join('')
    : `<li class="empty">${all.length ? 'No matches.' : 'No accounts yet. Add one, give it a voice key name like “insta”, then just say it.'}</li>`;
  const sample = all.slice(0, 3).map((e) => e.keyName);
  $('try').innerHTML = (sample.length ? sample : ['add instagram']).map((k) => `<button class="chip" data-say="${esc(k)}">“${esc(k)}”</button>`).join('');
}

export function renderAnswer(e: Entry | null, others: Entry[] = []) {
  S.current = e;
  const a = $('answer');
  hide('answer', !e);
  if (!e) return;
  const reused = reuseCount(e);
  a.innerHTML = `<div class="ans-head">${avatar(e)}<div class="meta" style="flex:1"><h2>${esc(e.service)}</h2><div class="small mute">Voice key “${esc(e.keyName)}”${reused ? ` · <span style="color:var(--warn)">same password used on ${reused} other account${reused > 1 ? 's' : ''}</span>` : ''}</div></div><button class="btn ghost" data-act="close" aria-label="Close">✕</button></div>
  ${e.username ? `<div class="field"><span class="k">Username</span><span class="v" id="aUser">${esc(e.username)}</span><button class="btn" data-act="cuser">Copy</button></div>` : ''}
  <div class="field"><span class="k">Password</span><span class="v" id="aPw">${DOTS}</span><button class="btn" data-act="reveal">Show</button><button class="btn pri" data-act="cpw">Copy</button></div>
  ${e.notes ? `<div class="field"><span class="k">Notes</span><span class="v" id="aNotes" style="font-family:inherit;white-space:pre-wrap">${esc(e.notes)}</span></div>` : ''}
  <div class="alts"><button class="btn ghost" data-act="speak">Read password aloud</button><button class="btn ghost" data-act="edit">Edit</button>${others.length ? `<span class="small mute">Not it?</span>${others.map((o) => `<button class="chip" data-pick="${esc(o.id)}">${esc(o.service)}</button>`).join('')}` : ''}</div>`;
}

/** Shows the same account again after its data changed, or closes the card if it's gone. */
export function refreshAnswer() {
  if (S.current) renderAnswer(S.vault?.entries.find((x) => x.id === S.current!.id) ?? null);
}

export function clearList() {
  $('list').innerHTML = $('answer').innerHTML = '';
  hide('answer', true);
  $('heard').textContent = '';
}

const copyPassword = (e: Entry) => copy(e.password, `${e.service} password copied`);

function reveal(button: HTMLButtonElement, password: string) {
  const field = document.getElementById('aPw')!;
  const set = (shown: boolean) => {
    field.textContent = shown ? password : DOTS;
    button.textContent = shown ? 'Hide' : 'Show';
  };
  const showing = button.textContent === 'Show';
  set(showing);
  if (showing) setTimeout(() => button.isConnected && button.textContent === 'Hide' && set(false), 15_000);
}

$('answer').addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest('button');
  const e = S.current;
  if (!b || !e) return;
  if (b.dataset.pick) {
    const picked = S.vault?.entries.find((x) => x.id === b.dataset.pick);
    if (!picked) return;
    renderAnswer(picked);
    if (prefs.auto) copyPassword(picked);
    return;
  }
  switch (b.dataset.act) {
    case 'close':
      return renderAnswer(null);
    case 'cpw':
      return void copyPassword(e);
    case 'cuser':
      return void copy(e.username ?? '', 'Username copied');
    case 'edit':
      return openEntry(e);
    case 'speak':
      return say(spell(e.password), true);
    case 'reveal':
      return reveal(b, e.password);
  }
});

$('list').addEventListener('click', (ev) => {
  const target = ev.target as Element;
  const id = target.closest<HTMLElement>('.item')?.dataset.id;
  const e = S.vault?.entries.find((x) => x.id === id);
  if (!e) return;
  const act = target.closest('button')?.dataset.act;
  if (act === 'copy') copyPassword(e);
  else if (act === 'edit') openEntry(e);
  else {
    renderAnswer(e);
    $('answer').scrollIntoView({ block: 'nearest' });
  }
});
$('search').addEventListener('input', renderList);
$('bAdd').onclick = () => openEntry(null);
