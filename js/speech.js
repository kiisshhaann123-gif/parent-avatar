// Voice commands for lessons: the parent says a FUN LINGO word ("Dai, apple!") and Dai shows it.
// Uses the browser's own speech recognition (Safari on iPad / iPhone, Chrome). Nothing is recorded or sent anywhere by this file.

const SR_LANG = { en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', ne: 'ne-NP' };
// "Dai" as the recogniser tends to write it in each language (English also hears die / dye / day / thai)
const WAKE = {
  en: ['dai', 'die', 'dye', 'day', 'thai', 'tie', 'dye'],
  ja: ['だい', 'ダイ', '大', '台', 'たい'],
  ko: ['다이', '대이', '타이'],
  ne: ['दाइ', 'दाई', 'डाइ', 'दाय'],
};
// the lion answers to "lion" / "Leo"
export const WAKE_LION = { en: ['lion', 'leo', 'ryan'], ja: ['ライオン', 'らいおん', 'レオ'], ko: ['사자', '레오'], ne: ['सिंह', 'लायन', 'लियो'] };
export { WAKE };
const PUT_AWAY = {
  en: ['put it away', 'put away', 'put it down', 'all done'],
  ja: ['しまって', 'おしまい', 'ないない'],
  ko: ['치워', '내려놔', '끝'],
  ne: ['राख', 'राखौं', 'सकियो'],
};
// a few extra ways people say the English words
const EN_EXTRA = { thankyou: ['thank you', 'thanks'], mom: ['mum', 'mommy', 'mummy', 'mama'], dad: ['daddy', 'papa'], bye: ['bye bye', 'goodbye'] };

const SOCIAL = new Set(['hello', 'bye', 'thankyou', 'please', 'yes', 'no']);
const toKata = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const toHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const norm = (s) => s.toLowerCase().normalize('NFC').replace(/[.,!?¡¿。、！？「」"'’‘…\-]/g, ' ').replace(/\s+/g, ' ').trim();
const latin = (s) => /^[a-z ]+$/.test(s);

// all the ways each word may be heard: the home language, the language being learnt and English
export function buildVocab(WORDS, langs) {
  const vocab = [];
  for (const w of Object.keys(WORDS)) {
    const forms = new Set();
    for (const l of new Set([...langs, 'en'])) {
      const s = WORDS[w] && WORDS[w][l]; if (!s) continue;
      const n = norm(s); forms.add(n);
      if (l === 'ja') { forms.add(toKata(n)); forms.add(toHira(n)); }
    }
    for (const x of EN_EXTRA[w] || []) forms.add(x);
    vocab.push({ word: w, forms: [...forms].filter((f) => f.length >= 2).sort((a, b) => b.length - a.length) });
  }
  return vocab;
}
function find(text, form) { // position of a form in the heard text (whole words for English, anywhere for the other scripts)
  if (latin(form)) { const m = new RegExp(`(^| )${form}( |$)`).exec(text); return m ? m.index + m[1].length : -1; }
  return text.indexOf(form);
}
// what a heard sentence asks for: { word, at } | { putAway: true } | null
export function matchCommand(heard, vocab, { wake = true, lang = 'en', wakeWords = WAKE } = {}) {
  const text = norm(heard);
  const textNoSpace = text.replace(/ /g, '');
  let wakeAt = -1;
  if (wake) {
    for (const l of new Set([lang, 'en'])) for (const f of wakeWords[l] || []) {
      const i = find(text, f); if (i >= 0 && (wakeAt < 0 || i < wakeAt)) wakeAt = i;
    }
    if (wakeAt < 0) return null;
  }
  for (const l of new Set([lang, 'en'])) for (const f of PUT_AWAY[l] || []) {
    const i = find(text, f); if (i >= 0 && i >= wakeAt) return { putAway: true };
  }
  const hits = [];
  for (const v of vocab) for (const f of v.forms) {
    let i = find(text, f), t = text, len = f.length;
    if (i < 0 && !latin(f)) { t = textNoSpace; len = f.replace(/ /g, '').length; i = textNoSpace.indexOf(f.replace(/ /g, '')); } // Japanese / Korean often come without spaces
    if (i >= 0 && (t !== text || i >= wakeAt)) hits.push({ word: v.word, at: i, end: i + len, sp: t === text });
  }
  // a word hidden inside a longer one doesn't count (हात "hand" inside हात्ती "elephant")
  const real = hits.filter((h) => !hits.some((o) => o !== h && o.sp === h.sp && o.at <= h.at && o.end >= h.end && o.end - o.at > h.end - h.at));
  if (!real.length) return null;
  // a thing to show beats a polite word ("apple, please"); otherwise the last word said wins
  real.sort((a, b) => (SOCIAL.has(a.word) - SOCIAL.has(b.word)) || (b.at - a.at));
  return { word: real[0].word, at: real[0].at };
}

export class VoiceCommands {
  constructor({ onCommand, onHeard, onState }) {
    this.onCommand = onCommand; this.onHeard = onHeard || (() => {}); this.onState = onState || (() => {});
    this.on = false; this.rec = null; this.busyUntil = 0; this.lastWord = null; this.lastAt = 0; this.done = new Set();
  }
  static supported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
  start({ lang, vocab, wake }) {
    this.lang = lang; this.vocab = vocab; this.wake = wake;
    if (this.on) { this.restart(); return; }
    this.on = true; this.restart();
  }
  setOptions({ lang, vocab, wake }) {
    const relang = lang && lang !== this.lang;
    Object.assign(this, { lang: lang || this.lang, vocab: vocab || this.vocab, wake: wake ?? this.wake });
    if (this.on && relang) this.restart();
  }
  stop() { this.on = false; try { this.rec && this.rec.abort(); } catch (e) {} this.rec = null; this.onState('off'); }
  // while Dai is saying a line the microphone hears him too: ignore commands for that long
  hold(ms) { this.busyUntil = performance.now() + ms; }
  restart() {
    try { this.rec && this.rec.abort(); } catch (e) {}
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { this.onState('unsupported'); return; }
    const rec = new SR();
    rec.lang = SR_LANG[this.lang] || 'en-US'; rec.continuous = true; rec.interimResults = true;
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const text = ev.results[i][0].transcript;
        this.onHeard(text, ev.results[i].isFinal);
        const key = this.session + ':' + i;
        if (this.done.has(key)) continue; // this sentence already gave its command
        const m = matchCommand(text, this.vocab, { wake: this.wake, lang: this.lang, wakeWords: this.wakeWords || WAKE });
        if (!m) continue;
        const now = performance.now();
        if (now < this.busyUntil) continue;
        if (m.word && m.word === this.lastWord && now - this.lastAt < 4000) continue; // same word again straight away
        this.done.add(key); this.lastWord = m.word || null; this.lastAt = now;
        this.onCommand(m);
      }
    };
    rec.onerror = (e) => { this.onState('error', e.error); if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.on = false; };
    rec.onend = () => { if (this.on) setTimeout(() => this.on && this.restart(), 300); else this.onState('off'); }; // Safari stops after a while: keep listening
    rec.onstart = () => this.onState('listening');
    this.session = (this.session || 0) + 1;
    this.rec = rec;
    try { rec.start(); } catch (e) { this.onState('error', e.message); }
  }
}
