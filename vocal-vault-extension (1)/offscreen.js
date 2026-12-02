'use strict';
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (!msg || msg.target !== 'offscreen' || msg.type !== 'clear-clipboard') return;
  const t = document.getElementById('t');
  t.value = ' '; t.select(); document.execCommand('copy'); // overwrite the copied password
  reply({ ok: true });
});
