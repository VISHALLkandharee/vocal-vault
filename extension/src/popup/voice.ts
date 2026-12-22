// Listening, and answering what was said or typed.
import { answerTo, core, intent, listNames, rank, type Entry } from '@core';
import { send } from '../messages';
import { $, clearHash, isTab, onSubmit, openTab, setHeard, setMini, setStatus, text, view } from './dom';
import { openEdit } from './edit';
import { tryFill } from './fill';
import { renderAnswer } from './list';
import { enterMain } from './start';
import { S } from './state';
import { lock } from './vault';

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!Recognition;

export const say = (t: string) => {
  if (S.prefs.speak !== false) send({ type: 'speak', text: t }).catch(() => {});
};
/** Says something, then continues once the sentence has finished. */
function sayThen(t: string, next?: () => void) {
  let fired = false;
  const go = () => {
    if (fired) return;
    fired = true;
    if (next) setTimeout(next, 250);
  };
  if (S.prefs.speak === false) return go();
  send({ type: 'speak', text: t, wait: true }).then(go, go);
  setTimeout(go, 2200 + t.length * 90);
}

let recognition: SpeechRecognition | null = null;
let listening = false;
let stopping = false;
let viaVoice = false;
/** A follow-up question in progress: how often we asked, and the accounts to choose between. */
let convo: { tries: number; options: Entry[] | null } = { tries: 0, options: null };
const resetConvo = () => (convo = { tries: 0, options: null });
const exampleKey = () => S.vault?.entries[0]?.keyName || 'insta';
const hintLine = () => `Say an account name, like “${exampleKey()}”`;

/** Asks a follow-up question and listens again: by voice only, at most twice, staying in the small pill. */
function askAgain(spoken: string, status: string, heard?: string) {
  setStatus(status, heard);
  if (!viaVoice) {
    setMini(false);
    return say(spoken.replace(/ Say another name\.$| Which account\?$/, ''));
  }
  if (convo.tries >= 2) {
    resetConvo();
    setMini(false);
    return sayThen('Okay. You can also type the name.');
  }
  convo.tries++;
  sayThen(spoken, () => {
    if (S.vault && !listening) listen(true);
  });
}

export async function micState(): Promise<PermissionState> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'prompt';
  }
}
function askForMic() {
  setMini(false);
  $('bMicEnable').hidden = false;
  setStatus('Microphone not enabled yet');
  if (isTab) view('vMic');
}

const VOICE_ERRORS: Record<string, string> = {
  'audio-capture': 'No microphone found',
  network: 'Speech needs internet — type below',
  aborted: 'Say a key name',
};
export async function listen(followUp = false) {
  if (!S.vault) return;
  if (!followUp) resetConvo();
  if (listening) {
    stopping = true;
    recognition?.stop();
    return;
  }
  stopping = false;
  if (!Recognition) {
    setStatus('Voice not available — type below');
    return $('cmd').focus();
  }
  if ((await micState()) !== 'granted') return askForMic();
  const rec = (recognition = new Recognition());
  rec.lang = S.prefs.lang;
  rec.interimResults = true;
  rec.maxAlternatives = 4;
  rec.continuous = false;
  let done = false;
  const orbs = (on: boolean) => {
    listening = on;
    $('orb').classList.toggle('on', on);
    $('mOrb').classList.toggle('on', on);
  };
  const missed = () => {
    done = viaVoice = true;
    askAgain(convo.options ? `Say ${listNames(convo.options)}.` : 'I didn’t catch that. Which account?', 'Didn’t hear anything', hintLine());
  };
  rec.onstart = () => {
    orbs(true);
    setStatus('Listening…', convo.options ? listNames(convo.options) + '?' : hintLine());
  };
  rec.onresult = (ev) => {
    const results = [...ev.results];
    const heard = results.map((r) => r[0]!.transcript).join('');
    setHeard('“' + heard.trim() + '”');
    const last = results.at(-1)!;
    if (!last.isFinal || done) return;
    done = viaVoice = true;
    handle(heard, [heard, ...[...last].map((a) => a.transcript)]);
  };
  rec.onerror = (ev) => {
    if (ev.error === 'no-speech') return missed();
    done = true;
    setMini(false);
    if (ev.error === 'not-allowed') return askForMic();
    setStatus(VOICE_ERRORS[ev.error] || 'Voice error: ' + ev.error);
  };
  rec.onend = () => {
    orbs(false);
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

function found(e: Entry, others: Entry[] = []) {
  if (S.site) return void tryFill(e);
  setMini(false);
  setStatus(`Found ${e.service}`);
  say(`Found ${e.service}.`);
  renderAnswer(e, others);
}

async function handle(said: string, heard: string[] = []) {
  if (!S.vault) return;
  const alts = [...new Set((heard.length ? heard : [said]).map((s) => s.trim()).filter(Boolean))];
  if (convo.options) {
    const options = convo.options;
    const pick = answerTo(options, said, alts, S.vault.entries);
    if (!pick) return askAgain(`Say ${listNames(options)}.`, 'Which one?', listNames(options) + '?');
    resetConvo();
    if (pick !== 'new') return found(pick);
  }
  const it = intent(said, S.vault.entries);
  if (it.type === 'lock') {
    resetConvo();
    return lock();
  }
  if (it.type === 'add') {
    resetConvo();
    setMini(false);
    return openEdit(null, it.name);
  }
  if (!S.vault.entries.length) {
    resetConvo();
    setMini(false);
    setStatus('Vault is empty — add an account');
    return say('Your vault is empty. Add an account first.');
  }
  const words = core(said).join(' ');
  if (!words) return askAgain(`Which account? Say its name, like ${exampleKey()}.`, 'Which account?', `Say a name, like “${exampleKey()}”`);
  const matches = rank(S.vault.entries, alts, S.site?.url.hostname);
  const top = matches[0];
  if (!top) {
    renderAnswer(null);
    return askAgain(`I couldn't find ${words}. Say another name.`, `No match for “${words}”`, 'Say another name');
  }
  const close = matches.slice(1, 3).filter((x) => top.s - x.s < 0.06).map((x) => x.e); // prettier-ignore
  if (close.length) {
    convo.options = [top.e, ...close];
    return askAgain(`Did you mean ${listNames(convo.options)}?`, 'Which one?', listNames(convo.options) + '?');
  }
  resetConvo();
  found(top.e, matches.slice(1, 4).filter((x) => top.s - x.s < 0.12).map((x) => x.e)); // prettier-ignore
}

$('orb').onclick = $('mOrb').onclick = () => listen();
$('bMore').onclick = () => {
  stopListening();
  setMini(false);
  $('cmd').focus();
};
onSubmit('fCmd', () => {
  const v = $('cmd').value.trim();
  if (!v) return;
  viaVoice = false;
  setHeard('“' + v + '”');
  $('cmd').value = '';
  handle(v);
});

/* ---------- microphone permission: Chrome only asks from a full tab ---------- */
$('bLock').onclick = () => lock();

$('bMicEnable').onclick = () => (isTab ? view('vMic') : openTab('mic'));
$('bMicAllow').onclick = async () => {
  text('micErr', '');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    $('bMicAllow').hidden = true;
    $('micDone').hidden = false;
  } catch (err) {
    text(
      'micErr',
      (err as Error)?.name === 'NotAllowedError'
        ? 'Blocked. Click the icon at the left of the address bar, set Microphone to Allow, then try again.'
        : 'No microphone found. Plug one in and try again.',
    );
  }
};
$('bMicContinue').onclick = () => {
  clearHash();
  enterMain();
};
