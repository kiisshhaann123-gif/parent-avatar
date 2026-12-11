// Words from FUN LINGO that parents can show while teaching.
// Pictures: js/art.js (same as FUN LINGO). Words: content/words.json. Sounds: content/audio/<lang>/w.<word>.say.mp3

export const TOPICS = {
  Food: ['apple', 'banana', 'milk', 'water', 'rice', 'egg'],
  Animals: ['dog', 'cat', 'cow', 'bird', 'fish', 'butterfly', 'elephant', 'monkey'],
  Body: ['hand', 'eyes', 'nose'],
  Colours: ['red', 'blue', 'yellow', 'green', 'white', 'black'],
  People: ['mom', 'dad', 'baby'],
  Words: ['hello', 'bye', 'thankyou', 'please', 'yes', 'no'],
};
// things Dai can hold up in his hand (the rest only show as a card)
export const HOLDABLE = new Set([...TOPICS.Food, ...TOPICS.Animals, ...TOPICS.Colours]);
export const LANGS = [['en', 'English'], ['ja', '日本語'], ['ko', '한국어'], ['ne', 'नेपाली']];

let WORDS = {};
export async function loadWords() {
  try { WORDS = await (await fetch(new URL('../content/words.json', import.meta.url))).json(); } catch (e) { WORDS = {}; }
  return WORDS;
}
export function label(w, lang) {
  const s = (WORDS[w] && WORDS[w][lang]) || '';
  return lang === 'en' ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
export const audioUrl = (w, lang) => new URL(`../content/audio/${lang}/w.${w}.say.mp3`, import.meta.url).href;
