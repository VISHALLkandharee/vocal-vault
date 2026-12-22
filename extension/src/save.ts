// The small "Save this login?" card shown on the page.
import { send } from './messages';
import type { ElementIds } from './save-elements';

const $ = <K extends keyof ElementIds>(id: K): ElementIds[K] => document.getElementById(id) as unknown as ElementIds[K];
const fit = () => send({ type: 'cap-fit', h: Math.ceil($('card').getBoundingClientRect().height) + 2 }).catch(() => {});
const dismiss = (never = false) => send({ type: 'cap-dismiss', never });

async function load() {
  const info = await send({ type: 'cap-info' });
  if (!info?.ok) return dismiss();
  const update = info.mode === 'update';
  $('title').textContent = update ? `Update ${info.service} password?` : `Save login for ${info.base}?`;
  $('who').textContent = info.username ? `${info.username} · ${info.base}` : info.base!;
  $('keyRow').classList.toggle('hidden', update);
  $('key').value = info.suggestedKey || '';
  if (info.locked) $('msg').textContent = 'Vocal Vault is locked. Press Alt+Shift+V, unlock, then click Save.';
  return fit();
}
$('bSave').onclick = async () => {
  $('bSave').disabled = true;
  $('msg').classList.remove('ok');
  const r = await send({ type: 'cap-save', voiceKey: $('key').value.trim() }).catch(() => undefined);
  $('bSave').disabled = false;
  if (r?.ok) {
    $('msg').classList.add('ok');
    $('msg').textContent = r.updated ? 'Password updated ✓' : `Saved ✓ Next time, just say “${r.keyName}”.`;
    $('btns').classList.add('hidden');
    $('keyRow').classList.add('hidden');
    setTimeout(dismiss, 2600);
  } else $('msg').textContent = r?.locked ? 'Still locked. Press Alt+Shift+V, unlock Vocal Vault, then click Save again.' : r?.error || 'Could not save.';
  fit();
};
$('bLater').onclick = $('bClose').onclick = () => dismiss();
$('bNever').onclick = () => dismiss(true);
$('key').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('bSave').click();
  if (e.key === 'Escape') $('bLater').click();
});
load();
