// The add / edit account dialog.
import { core, generate, splitList, strength, uid, voiceKeyClash, type Entry } from '@core';
import { $, hide, onSubmit, toast } from './dom';
import { renderAnswer, renderList } from './list';
import { S } from './state';
import { persist } from './vault';
import { setStatus } from './voice';

let editing: Entry | null = null;
let snapshot = '';
const formState = () => [...document.querySelectorAll<HTMLInputElement>('#fEntry input,#fEntry textarea')].map((i) => i.value).join('\0');
export const entryDirty = () => $('dEntry').open && formState() !== snapshot;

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
  $('eShow').textContent = shown ? 'Hide' : 'Show';
}

export function openEntry(e: Entry | null, spokenName = '') {
  editing = e;
  $('eTitle').textContent = e ? 'Edit account' : 'Add account';
  $('eService').value = e ? e.service : spokenName.replace(/\b\w/g, (c) => c.toUpperCase());
  $('eKey').value = e ? e.keyName : spokenName;
  $('eAliases').value = (e?.aliases ?? []).join(', ');
  $('eUser').value = e?.username ?? '';
  $('ePw').value = e?.password ?? '';
  $('eNotes').value = e?.notes ?? '';
  showPassword(false);
  $('eErr').textContent = '';
  hide('eDel', !e);
  $('eDel').textContent = 'Delete';
  delete $('eDel').dataset.armed;
  paint();
  $('dEntry').showModal();
  snapshot = formState();
  (e || spokenName ? $('eUser') : $('eService')).focus();
}

/** Returns a function that puts the vault back as it is now, for when saving fails. */
function snapshotVault() {
  const { entries, deleted } = structuredClone(S.vault!);
  return () => {
    if (S.vault) Object.assign(S.vault, { entries, deleted });
  };
}

$('ePw').addEventListener('input', paint);
$('eShow').onclick = () => showPassword($('ePw').type === 'password');
$('eGen').onclick = () => {
  $('ePw').value = generate(20);
  showPassword(true);
  paint();
};
$('eCancel').onclick = () => $('dEntry').close();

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
  S.vault.deleted = { ...S.vault.deleted, [id]: Date.now() };
  try {
    await persist();
  } catch {
    undo();
    if (S.vault) toast('Could not save — storage full or blocked');
    return;
  }
  if (S.current?.id === id) renderAnswer(null);
  $('dEntry').close();
  renderList();
  toast('Deleted');
};

onSubmit('fEntry', async () => {
  const err = $('eErr');
  const service = $('eService').value.trim();
  const keyName = $('eKey').value.trim();
  const password = $('ePw').value;
  const aliases = splitList($('eAliases').value);
  if (!S.vault) return;
  if (!service || !keyName || !password) {
    err.textContent = 'Account, voice key and password are required.';
    return;
  }
  if (!core(keyName).length) {
    err.textContent = 'Pick a voice key with a real word in it (e.g. “insta”, not “my”).';
    return;
  }
  const clash = voiceKeyClash(S.vault.entries, [keyName, ...aliases], editing?.id);
  if (clash) {
    err.textContent = `“${clash.name}” is already the voice key for ${clash.entry.service}. Use a different one.`;
    return;
  }
  const undo = snapshotVault();
  const now = Date.now();
  const fields = { service, keyName, aliases, username: $('eUser').value.trim(), password, notes: $('eNotes').value, updated: now };
  // A sync may have swapped in a newer copy of this account while the form was open: change the one in the vault.
  const target = editing && (S.vault.entries.find((e) => e.id === editing!.id) ?? editing);
  if (target) {
    Object.assign(target, fields);
    if (!S.vault.entries.includes(target)) S.vault.entries.push(target); // deleted elsewhere while being edited here: the edit wins
  } else S.vault.entries.push({ id: uid(), created: now, ...fields });
  try {
    await persist();
  } catch {
    undo();
    err.textContent = 'Could not save — browser storage is full or blocked.';
    return;
  }
  $('dEntry').close();
  renderList();
  if (target && S.current?.id === target.id) renderAnswer(target);
  toast(`Saved. Say “${keyName}” to get it.`);
  setStatus('Tap and say a key name', '');
});
