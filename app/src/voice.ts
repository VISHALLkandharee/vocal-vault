// Listening, and answering what was said or typed.
import { answerTo, core, intent, listNames, rank, type Entry } from '@core';
import { copy } from './clipboard';
import { $, onSubmit } from './dom';
import { openEntry } from './entry';
import { renderAnswer } from './list';
import { lock } from './lock';
import { prefs } from './prefs';
import { say, sayThen, spell, stopSpeaking } from './speech';
import { S } from './state';

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!Recognition;

let recognition: SpeechRecognition | null = null;
let listening = false;
let stopping = false;
let viaVoice = false;
/** A follow-up question in progress: how often we asked, and the accounts to choose between. */
let convo: { tries: number; options: Entry[] | null } = { tries: 0, options: null };
const resetConvo = () => (convo = { tries: 0, options: null });
const exampleKey = () => S.vault?.entries[0]?.keyName || 'insta';

export function setStatus(status: string, heard?: string) {
  $('status').textContent = status;
  $('status').classList.toggle('long', status.length > 42);
  if (heard !== undefined) $('heard').textContent = heard;
}
const quote = (s: string) => ($('heard').textContent = '“' + s.trim() + '”');

/** Asks a follow-up question and listens again: by voice only, and at most twice. */
function askAgain(spoken: string, status: string) {
  setStatus(status);
  if (!viaVoice) return say(spoken.replace(/ Say another name\.| Which account\?$/, '')); // typed: answer, but don't open the mic
  if (convo.tries >= 2) {
    resetConvo();
    return sayThen('Okay. You can also type the name below.');
  }
  convo.tries++;
  sayThen(spoken, () => {
    if (S.vault && !document.hidden && !listening) listen(true);
  });
}

async function handle(text: string, heard: string[] = []) {
  if (!S.vault) return;
  const alts = (heard.length ? heard : [text]).filter(Boolean);
  if (convo.options) {
    const options = convo.options;
    const pick = answerTo(options, text, alts, S.vault.entries);
    if (!pick) return askAgain(`Say ${listNames(options)}.`, 'Which one?');
    resetConvo();
    if (pick !== 'new') return found(pick, []);
  }
  const it = intent(text, S.vault.entries);
  if (it.type === 'lock') {
    resetConvo();
    say('Locked');
    return lock();
  }
  if (it.type === 'add') {
    resetConvo();
    openEntry(null, it.name);
    return setStatus(it.name ? `Adding “${it.name}”` : 'Adding a new account');
  }
  if (!S.vault.entries.length) {
    resetConvo();
    setStatus('Your vault is empty');
    return say('Your vault is empty. Add an account first.');
  }
  const words = core(text).join(' ');
  if (!words) return askAgain(`Which account? Say its name, like ${exampleKey()}.`, 'Which account?');
  const matches = rank(S.vault.entries, alts);
  const top = matches[0];
  if (!top) {
    renderAnswer(null);
    return askAgain(`I couldn't find ${words}. Say another name.`, `No match for “${words}”`);
  }
  const close = matches.slice(1, 3).filter((x) => top.s - x.s < 0.06).map((x) => x.e); // prettier-ignore
  if (close.length) {
    convo.options = [top.e, ...close];
    renderAnswer(top.e, close);
    return askAgain(`Did you mean ${listNames(convo.options)}?`, 'Which one did you mean?');
  }
  resetConvo();
  return found(top.e, matches.slice(1, 4).filter((x) => top.s - x.s < 0.15).map((x) => x.e)); // prettier-ignore
}

async function found(e: Entry, others: Entry[]) {
  renderAnswer(e, others);
  const copied = prefs.auto && (await copy(e.password, `${e.service} password copied`));
  setStatus(`Found ${e.service}`);
  if (prefs.read) say(`${e.service}. Password: ${spell(e.password)}`, true);
  else say(`Found ${e.service}.${copied ? ' Password copied.' : ' Tap copy to use it.'}`);
  $('answer').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
}

function micHelp() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'Microphone blocked. Open iPhone Settings → Safari → Microphone → Allow, then reopen this page.';
  if (/Android/.test(ua))
    return matchMedia('(display-mode: standalone)').matches
      ? 'Microphone blocked. Long-press the Vocal Vault icon → App info → Permissions → Microphone → Allow.'
      : 'Microphone blocked. Tap the icon left of the address bar → Permissions → Microphone → Allow, then reload.';
  return 'Microphone blocked. Click the icon left of the address bar → Microphone → Allow, then reload.';
}
const VOICE_ERRORS: Record<string, () => string> = {
  'not-allowed': micHelp,
  'service-not-allowed': () => 'Speech service unavailable — type instead',
  'audio-capture': () => 'No microphone found',
  network: () => 'Speech service needs a connection — type instead',
};

export function listen(followUp = false) {
  if (!S.vault) return;
  if (!followUp) resetConvo();
  if (!Recognition) {
    setStatus('Voice isn’t supported in this browser', 'Use Chrome, Edge or Safari — or type below.');
    $('cmd').focus();
    return;
  }
  if (listening) {
    stopping = true;
    recognition?.stop();
    return;
  }
  stopping = false;
  stopSpeaking();
  const rec = (recognition = new Recognition());
  rec.lang = prefs.lang;
  rec.interimResults = true;
  rec.maxAlternatives = 4;
  rec.continuous = false;
  let done = false;
  const missed = () => {
    done = viaVoice = true;
    askAgain(convo.options ? `Say ${listNames(convo.options)}.` : 'I didn’t catch that. Which account?', 'Didn’t hear anything');
  };
  rec.onstart = () => {
    listening = true;
    $('orb').classList.add('on');
    setStatus('Listening…', convo.options ? listNames(convo.options) + '?' : `Say an account name, like “${exampleKey()}”`);
  };
  rec.onresult = (ev) => {
    const results = [...ev.results];
    const text = results.map((r) => r[0]!.transcript).join('');
    quote(text);
    const last = results.at(-1)!;
    if (!last.isFinal || done) return;
    done = viaVoice = true;
    handle(text, [text, ...[...last].map((a) => a.transcript)]);
  };
  rec.onerror = (ev) => {
    if (ev.error === 'no-speech') return missed();
    done = true;
    setStatus(VOICE_ERRORS[ev.error]?.() ?? 'Voice error: ' + ev.error);
  };
  rec.onend = () => {
    listening = false;
    $('orb').classList.remove('on');
    if (done) return;
    if (!stopping) return missed();
    done = true;
    setStatus('Stopped. Tap the mic to try again.');
  };
  try {
    rec.start();
  } catch {
    setStatus('Couldn’t start the microphone');
  }
}
export function stopListening() {
  try {
    recognition?.abort();
  } catch {
    /* wasn't listening */
  }
}

function typed(text: string) {
  viaVoice = false;
  quote(text);
  handle(text);
}
$('orb').onclick = () => listen();
onSubmit('fCmd', () => {
  const v = $('cmd').value.trim();
  if (!v) return;
  $('cmd').value = '';
  typed(v);
});
$('try').addEventListener('click', (ev) => {
  const say = (ev.target as Element).closest<HTMLElement>('[data-say]')?.dataset.say;
  if (!say) return;
  resetConvo();
  typed(say);
});
document.addEventListener('keydown', (ev) => {
  if (!S.vault || ev.metaKey || ev.ctrlKey || document.querySelector('dialog[open]')) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
  if (ev.key.toLowerCase() === 'v') {
    ev.preventDefault();
    listen();
  } else if (ev.key === '/') {
    ev.preventDefault();
    $('cmd').focus();
  }
});
