// Adding and editing an account.
import { baseDomain, cleanSite, core, generate, splitList, strength, uid, voiceKeyClash, type Entry } from '@core';
import { $, onSubmit, setStatus, text, toast, view } from './dom';
import { renderAnswer, renderLists } from './list';
import { S } from './state';
import { persist } from './vault';

let editing: Entry | null = null;

const METER = ['var(--bad)', 'var(--bad)', 'var(--warn)', 'var(--ok)', 'var(--ok)'];
export function paintMeter(meter: HTMLElement, hint: HTMLElement, password: string) {
  const r = strength(password);
  meter.style.width = r.s * 25 + '%';
  meter.style.background = METER[r.s]!;
  hint.textContent = password ? `${r.l} · ~${r.bits} bits` : '';
}
const paint = () => paintMeter($('eMeter'), $('eHint'), $('ePw').value);
function showPassword(shown: boolean) {
  $('ePw').type = shown ? 'text' : 'password';
  text('eShow', shown ? 'Hide' : 'Show');
}

export function openEdit(e: Entry | null, spokenName = '') {
  editing = e;
  text('eTitle', e ? 'Edit account' : 'Add account');
  $('eService').value = e ? e.service : spokenName.replace(/\b\w/g, (c) => c.toUpperCase());
  $('eKey').value = e ? e.keyName : spokenName;
  $('eAliases').value = (e?.aliases ?? []).join(', ');
  $('eSites').value = e ? (e.sites ?? []).join(', ') : S.site ? baseDomain(S.site.url.hostname) : '';
  $('eUser').value = e?.username ?? '';
  $('ePw').value = e?.password ?? '';
  $('eNotes').value = e?.notes ?? '';
  showPassword(false);
  text('eErr', '');
  $('eDel').hidden = !e;
  text('eDel', 'Delete');
  delete $('eDel').dataset.armed;
  paint();
  view('vEdit');
  (e || spokenName ? $('eUser') : $('eService')).focus();
}
$('ePw').addEventListener('input', paint);
$('eShow').onclick = () => showPassword($('ePw').type === 'password');
$('eGen').onclick = () => {
  $('ePw').value = generate(20);
  showPassword(true);
  paint();
};
$('eCancel').onclick = () => view('vMain');

$('eDel').onclick = async () => {
  const b = $('eDel');
  if (!b.dataset.armed) {
    b.dataset.armed = '1';
    b.textContent = 'Tap again to delete';
    return;
  }
  if (!editing || !S.vault) return;
  const { id } = editing;
  const undo = snapshotVault();
  S.vault.entries = S.vault.entries.filter((x) => x.id !== id);
  S.vault.deleted = { ...S.vault.deleted, [id]: Date.now() }; // so other devices delete it too
  try {
    await persist();
  } catch {
    undo();
    return text('eErr', 'Could not save.');
  }
  if (S.current?.id === id) renderAnswer(null);
  renderLists();
  view('vMain');
  toast('Deleted');
};

/** Returns a function that puts the vault back as it is now, for when saving fails. */
function snapshotVault() {
  const { entries, deleted } = structuredClone(S.vault!);
  return () => {
    if (S.vault) Object.assign(S.vault, { entries, deleted });
  };
}

onSubmit('fEntry', async () => {
  if (!S.vault) return;
  const service = $('eService').value.trim();
  const keyName = $('eKey').value.trim();
  const password = $('ePw').value;
  const aliases = splitList($('eAliases').value);
  const sites = [...new Set($('eSites').value.split(',').map(cleanSite).filter(Boolean))];
  if (!service || !keyName || !password) return text('eErr', 'Account, voice key and password are required.');
  if (!core(keyName).length) return text('eErr', 'Use a real word as the voice key, like “insta”.');
  const clash = voiceKeyClash(S.vault.entries, [keyName, ...aliases], editing?.id);
  if (clash) return text('eErr', `“${clash.name}” is already the voice key for ${clash.entry.service}.`);
  const undo = snapshotVault();
  const now = Date.now();
  const fields = { service, keyName, aliases, sites, username: $('eUser').value.trim(), password, notes: $('eNotes').value, updated: now };
  const target = editing && (S.vault.entries.find((e) => e.id === editing!.id) ?? editing);
  if (target) {
    Object.assign(target, fields);
    if (!S.vault.entries.includes(target)) S.vault.entries.push(target); // deleted elsewhere while being edited here: the edit wins
  } else S.vault.entries.push({ id: uid(), created: now, ...fields });
  try {
    await persist();
  } catch {
    undo();
    return text('eErr', 'Could not save.');
  }
  renderLists();
  if (target && S.current?.id === target.id) renderAnswer(target);
  view('vMain');
  setStatus(`Saved. Say “${keyName}” to use it.`, '');
});
