'use strict';
{
const $ = s => document.querySelector(s);
const send = m => chrome.runtime.sendMessage(m);
const fit = () => send({ type: 'cap-fit', h: Math.ceil($('#card').getBoundingClientRect().height) + 2 }).catch(() => { });
let info = null;
async function load() {
  info = await send({ type: 'cap-info' });
  if (!info || !info.ok) return send({ type: 'cap-dismiss' });
  $('#title').textContent = info.mode === 'update' ? `Update ${info.service} password?` : `Save login for ${info.base}?`;
  $('#who').textContent = info.username ? `${info.username} · ${info.base}` : info.base;
  $('#keyRow').classList.toggle('hidden', info.mode === 'update');
  $('#key').value = info.suggestedKey || '';
  if (info.locked) $('#msg').textContent = 'Vocal Vault is locked. Press Alt+Shift+V, unlock, then click Save.';
  fit();
}
$('#bSave').onclick = async () => {
  $('#bSave').disabled = true; $('#msg').classList.remove('ok');
  const r = await send({ type: 'cap-save', voiceKey: $('#key').value.trim() });
  $('#bSave').disabled = false;
  if (r && r.ok) {
    $('#msg').classList.add('ok');
    $('#msg').textContent = r.updated ? 'Password updated ✓' : `Saved ✓ Next time, just say “${r.keyName}”.`;
    $('#btns').classList.add('hidden'); $('#keyRow').classList.add('hidden'); fit();
    setTimeout(() => send({ type: 'cap-dismiss' }), 2600);
  } else $('#msg').textContent = r && r.locked ? 'Still locked. Press Alt+Shift+V, unlock Vocal Vault, then click Save again.' : (r && r.error) || 'Could not save.';
  fit();
};
$('#bLater').onclick = () => send({ type: 'cap-dismiss' });
$('#bClose').onclick = () => send({ type: 'cap-dismiss' });
$('#bNever').onclick = () => send({ type: 'cap-dismiss', never: true });
$('#key').addEventListener('keydown', e => { if (e.key === 'Enter') $('#bSave').click(); if (e.key === 'Escape') $('#bLater').click(); });
load();
}
