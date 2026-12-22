// Autofill, with the checks that keep passwords off fake sites.
import { baseDomain, fillPage, matchesSite, type Entry, type FillResult } from '@core';
import { $, setMini, setStatus, text, view } from './dom';
import { copyPassword, renderAnswer, renderLists } from './list';
import { S } from './state';
import { persist } from './vault';
import { say } from './voice';

interface Question {
  title: string;
  text: string;
  yes: string;
  danger?: boolean;
  e: Entry;
  onYes: () => Promise<void>;
}
let asked: Question | null = null;
function ask(q: Question) {
  setMini(false);
  asked = q;
  text('cTitle', q.title);
  text('cText', q.text);
  text('cYes', q.yes);
  $('cYes').className = 'btn wide ' + (q.danger ? 'danger' : 'pri');
  view('vConfirm');
}
const answered = () => {
  const q = asked;
  asked = null;
  return q;
};
$('cYes').onclick = () => answered()?.onYes();
$('cCopy').onclick = () => {
  const q = answered();
  view('vMain');
  if (!q) return;
  renderAnswer(q.e);
  copyPassword(q.e);
};
$('cNo').onclick = () => {
  answered();
  view('vMain');
  setStatus('Cancelled', '');
};

export async function tryFill(e: Entry) {
  if (!S.site) return renderAnswer(e);
  const { protocol, hostname } = S.site.url;
  if (protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) return checkSite(e, hostname);
  say('Careful. This page is not secure.');
  ask({
    title: 'This page isn’t secure',
    text: `${hostname} doesn’t use https, so anything typed here can be read by others on the network.`,
    yes: 'Fill anyway',
    danger: true,
    e,
    onYes: () => checkSite(e, hostname),
  });
}

async function checkSite(e: Entry, host: string) {
  if (matchesSite(e, host)) return fill(e);
  const base = baseDomain(host);
  const known = e.sites ?? [];
  const linkAndFill = async () => {
    e.sites = [...known, base];
    e.updated = Date.now();
    await persist();
    await fill(e);
  };
  if (!known.length) {
    say(`Use ${e.service} on this site?`);
    return ask({
      title: `Use ${e.service} on ${base}?`,
      text: `Vocal Vault will remember ${base} for ${e.service}. Next time it fills instantly here — and warns you on look-alike sites.`,
      yes: 'Link site & fill',
      e,
      onYes: linkAndFill,
    });
  }
  say('Careful. This might be a fake site.');
  ask({
    title: 'This might be a fake site',
    text: `You’re on ${base}, but ${e.service} is saved for ${known.join(', ')}. Fake login pages copy the look of real ones. Only continue if you’re sure ${base} belongs to ${e.service}.`,
    yes: `Fill and trust ${base}`,
    danger: true,
    e,
    onYes: linkAndFill,
  });
}

async function runInPage(e: Entry): Promise<FillResult[]> {
  const tabId = S.site!.id;
  const args: [string, string] = [e.username || '', e.password];
  for (const target of [{ tabId, allFrames: true }, { tabId }])
    try {
      const results = await chrome.scripting.executeScript({ target, func: fillPage, args });
      return results.map((r) => r.result as FillResult | undefined).filter((r) => !!r);
    } catch {
      /* a frame we may not touch: try the main page alone */
    }
  return [];
}

async function fill(e: Entry) {
  view('vMain');
  const out = await runInPage(e);
  const hit = out.find((x) => x.pw) || out.find((x) => x.user);
  if (!hit) {
    setMini(false);
    setStatus('No login form on this page');
    renderAnswer(e);
    say(`Found ${e.service}, but there's no login form here.`);
    return;
  }
  e.used = Date.now();
  await persist().catch(() => {});
  renderLists();
  $('mOrb').classList.add('done');
  if (hit.pw) {
    say(`${e.service} password filled.`);
    setStatus(`Filled ${e.service} ✓`, '');
  } else {
    say(`${e.service} username filled. On the password step, press the shortcut again.`);
    setStatus('Username filled ✓', 'Press Alt+Shift+V again on the password step');
  }
  setTimeout(() => window.close(), hit.pw ? 650 : 2200);
}
