// The account lists and the answer card.
import { colorIndex, esc, initial, matchesSite, norm, strength, type Entry } from '@core';
import { send } from '../messages';
import { $, isTab, text, toast } from './dom';
import { openEdit } from './edit';
import { tryFill } from './fill';
import { S } from './state';

const DOTS = '••••••••••';
const avatar = (e: Entry) => `<div class="av c${colorIndex(e.service)}" aria-hidden="true">${esc(initial(e.service))}</div>`;
const button = (act: string, label: string, kind = '') => `<button class="btn ${kind} small-btn" data-act="${act}">${label}</button>`;

function row(e: Entry) {
  const reused = S.vault!.entries.some((o) => o.id !== e.id && o.password === e.password);
  const tags = (reused ? '<span class="tag">reused</span>' : '') + (strength(e.password).s <= 1 ? '<span class="tag">weak</span>' : '');
  return `<li class="item" data-id="${esc(e.id)}">${avatar(e)}<div class="meta"><div class="t">${esc(e.service)}${tags}</div><div class="s">“${esc(e.keyName)}”${e.username ? ' · ' + esc(e.username) : ''}</div></div>${S.site ? button('fill', 'Fill', 'pri') : button('copy', 'Copy')}${button('edit', 'Edit', 'ghost')}</li>`;
}

export function renderSite() {
  const el = $('site');
  if (!S.site) {
    el.innerHTML = isTab ? '<b>Vocal Vault</b>' : '<span>No website open</span>';
    return;
  }
  const { hostname, protocol } = S.site.url;
  const secure = protocol === 'https:';
  el.innerHTML = `<span class="dot ${secure ? '' : 'no'}"></span><b>${esc(hostname.replace(/^www\./, ''))}</b>`;
  el.title = secure ? 'Secure connection' : 'Not secure (http)';
}

export function renderLists() {
  if (!S.vault) return;
  const all = S.vault.entries;
  const here = S.site ? all.filter((e) => matchesSite(e, S.site!.url.hostname)) : [];
  $('siteBox').hidden = !here.length;
  $('siteList').innerHTML = here.map(row).join('');
  const q = norm($('search').value);
  const items = all
    .filter((e) => !q || norm([e.service, e.keyName, ...(e.aliases || []), e.username, ...(e.sites || [])].join(' ')).includes(q))
    .sort((a, b) => (b.used || 0) - (a.used || 0) || a.service.localeCompare(b.service));
  text('count', all.length ? `· ${all.length}` : '');
  $('list').innerHTML = items.length
    ? items.map(row).join('')
    : `<li class="empty">${all.length ? 'No matches.' : 'No accounts yet. Add one and give it a voice key like “insta”.'}</li>`;
}

export function renderAnswer(e: Entry | null, others: Entry[] = []) {
  S.current = e;
  const a = $('answer');
  a.hidden = !e;
  if (!e) {
    a.innerHTML = '';
    return;
  }
  const sites = (e.sites || []).join(', ');
  a.innerHTML = `<div class="ans-head">${avatar(e)}<div class="meta"><h3>${esc(e.service)}</h3><div class="small mute" id="aKey">Say “${esc(e.keyName)}”${sites ? ' · ' + esc(sites) : ''}</div></div>${S.site ? button('fill', 'Fill', 'pri') : ''}<button class="icon" data-act="close" aria-label="Close">✕</button></div>
  ${e.username ? `<div class="field"><span class="k">Username</span><span class="v" id="aUser">${esc(e.username)}</span>${button('cuser', 'Copy')}</div>` : ''}
  <div class="field"><span class="k">Password</span><span class="v" id="aPw">${DOTS}</span>${button('reveal', 'Show')}${button('cpw', 'Copy')}</div>
  ${others.length ? `<div class="field"><span class="k">Not it?</span><span class="v picks">${others.map((o) => `<button class="btn small-btn" data-pick="${esc(o.id)}">${esc(o.service)}</button>`).join(' ')}</span></div>` : ''}`;
}

/** Popup opens compact: only the mic and this site's accounts. The full list stays hidden from onlookers until asked for. */
export function setCompact(on: boolean) {
  const n = S.vault!.entries.length;
  const compact = on && !isTab && n > 0;
  $('allBox').hidden = compact;
  $('bShowAll').hidden = !compact;
  text('bShowAll', `Show all accounts (${n})`);
}

export async function copy(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    return toast('Copy was blocked');
  }
  send({ type: 'clip-copied' }).catch(() => {}); // the background worker clears it after 30 seconds
  toast(`${label} — clears in 30s`);
}
export const copyPassword = (e: Entry) => copy(e.password, `${e.service} password copied`);

function onRowClick(ev: MouseEvent) {
  const target = ev.target as Element;
  const id = target.closest<HTMLElement>('.item')?.dataset.id;
  const e = S.vault?.entries.find((x) => x.id === id);
  if (!e) return;
  const act = target.closest('button')?.dataset.act;
  if (act === 'edit') openEdit(e);
  else if (act === 'copy') copyPassword(e);
  else if (S.site) tryFill(e);
  else renderAnswer(e);
}
$('list').addEventListener('click', onRowClick);
$('siteList').addEventListener('click', onRowClick);
$('answer').addEventListener('click', (ev) => {
  const b = (ev.target as Element).closest('button');
  const e = S.current;
  if (!b || !e) return;
  if (b.dataset.pick) {
    const picked = S.vault?.entries.find((x) => x.id === b.dataset.pick);
    if (picked) S.site ? tryFill(picked) : renderAnswer(picked);
    return;
  }
  switch (b.dataset.act) {
    case 'close':
      return renderAnswer(null);
    case 'fill':
      return void tryFill(e);
    case 'cpw':
      return void copyPassword(e);
    case 'cuser':
      return void copy(e.username ?? '', 'Username copied');
    case 'reveal': {
      const showing = b.textContent === 'Show';
      document.getElementById('aPw')!.textContent = showing ? e.password : DOTS;
      b.textContent = showing ? 'Hide' : 'Show';
    }
  }
});
$('search').addEventListener('input', renderLists);
$('bAdd').onclick = () => openEdit(null);
$('bShowAll').onclick = () => {
  setCompact(false);
  $('search').focus();
};
