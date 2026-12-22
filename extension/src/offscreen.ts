// Overwrites a copied password on the clipboard.
chrome.runtime.onMessage.addListener((msg: { type?: string; target?: string } | undefined, _sender, reply: (r: unknown) => void) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'clear-clipboard') return;
  const t = document.getElementById('t') as HTMLTextAreaElement;
  t.value = ' ';
  t.select();
  document.execCommand('copy');
  reply({ ok: true });
});
export {};
