/**
 * What differs between spoken languages: which words are hesitations, and how
 * words are written next to each other.
 */
import type { Word } from "./transcript.js";

export const DEFAULT_LANGUAGE = "en";

/** A WhisperX language code ("en", "ja", "yue") in lower case, or null when it is not shaped like one. */
export function parseLanguage(value: unknown): string | null {
  const code = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z]{2,3}$/.test(code) ? code : null;
}

export interface FillerSet {
  /** Spellings that are only ever a hesitation. */
  always: string[];
  /** Spellings that are also ordinary words: a filler only when set off from the speech on both sides. */
  setOff: string[];
}

/**
 * Japanese: only the drawn-out spellings are cut wherever they are. あの and その
 * are far more often "that" (あの人, その後), and ええ can be a "yes", so they
 * count only when punctuation or a pause separates them from what follows and
 * what came before. まあ is left out altogether: it hedges what is said
 * (まあ、いいでしょう), so cutting it changes the tone, not just the pace.
 */
export const FILLERS: Record<string, FillerSet> = {
  en: { always: ["um", "uh", "uhm", "umm", "er", "erm", "ah", "hmm", "mm", "mhm"], setOff: [] },
  ja: {
    always: ["えー", "えーと", "えーっと", "えっと", "ええと", "ええっと", "えぇ", "えぇと", "ええー", "あー", "あのー", "あのう", "そのー", "うーん", "うーんと", "んー", "んーと"],
    setOff: ["あの", "その", "ええ"],
  },
};

/** A language without a list gets no filler cuts: another language's list would cut real words (German "um", "er"). */
export function fillerSet(language: string | undefined): FillerSet {
  const code = language ?? DEFAULT_LANGUAGE;
  return Object.hasOwn(FILLERS, code) ? FILLERS[code]! : { always: [], setOff: [] };
}

/** A word reduced to what is compared: no punctuation, no case, and a long vowel mark counted once. */
export const normWord = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "").replace(/ー{2,}/g, "ー");

export const SENTENCE_END = /[.!?。！？]["')\]」』）]?$/;
/** Ends in any mark that separates a word from the next one. */
export const BREAK_MARK = /[.!?,…。！？、，．]["')\]」』）]?$/;

// Kana, Han, CJK punctuation (U+3000-303F), the long vowel mark (U+30FC) and full-width forms (U+FF00-FF60).
// Escaped, because the characters themselves read as one range from the long vowel mark to the full-width end.
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\u30FC\uFF00-\uFF60]/u;
export const hasCjk = (s: string) => CJK.test(s);

/** Words as running text: Japanese and Chinese are written without spaces between them. */
export function joinWords(words: string[]): string {
  // Whole characters, not UTF-16 halves; two units are enough to hold the last one.
  const unspaced = (before: string, after: string) => CJK.test(Array.from(before.slice(-2)).at(-1) ?? "") && CJK.test(Array.from(after.slice(0, 2))[0] ?? "");
  return words.reduce((text, w, i) => text + (i && !unspaced(text, w) ? " " : "") + w, "");
}

/** How wide a word is on screen, in Latin letters: a full-width character takes about two. */
export const textWidth = (s: string) => [...s].reduce((n, c) => n + (CJK.test(c) ? 2 : 1), 0);

/** Particles a Japanese restart does not begin with; a repeat that starts on one is ordinary grammar (を開いて、…を開いて). */
export const JA_PARTICLES = new Set(["は", "が", "を", "に", "で", "と", "の", "へ", "も", "や", "か", "ね", "よ", "から", "まで", "より"]);

/** A word as the speech engine gave it; `spaced` marks a space before it in a language written without them. */
export type EngineWord = Word & { spaced?: boolean };

/** Characters this far apart are not one word. */
const WORD_GAP_US = 500_000;
const OPENING = /^[「『（(［\[【〈《“‘]+$/u;
/** A segment starting with one of these belongs to the one before it (え|ぇ). */
const TRAILING_KANA = /^[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮー]/u;

let segmenter: Intl.Segmenter | null = null;

interface Unit {
  text: string;
  wordLike: boolean;
  /** Index of the first and last engine word in the unit. */
  from: number;
  to: number;
}

/** Splits one unbroken run of engine words into dictionary words, keeping every engine word whole. */
function units(run: EngineWord[]): Unit[] {
  segmenter ??= new Intl.Segmenter("ja", { granularity: "word" });
  const owner: number[] = [];
  run.forEach((w, i) => {
    for (let k = 0; k < w.text.length; k++) owner.push(i);
  });
  const out: Unit[] = [];
  for (const s of segmenter.segment(run.map((w) => w.text).join(""))) {
    const from = owner[s.index]!;
    const to = owner[s.index + s.segment.length - 1]!;
    const prev = out[out.length - 1];
    if (prev && from <= prev.to) {
      // The segmenter split inside one engine word: keep that word in one piece.
      for (let i = prev.to + 1; i <= to; i++) prev.text += run[i]!.text;
      prev.to = Math.max(prev.to, to);
      prev.wordLike ||= Boolean(s.isWordLike);
      continue;
    }
    const text = run.slice(from, to + 1).map((w) => w.text).join("");
    out.push({ text, wordLike: Boolean(s.isWordLike), from, to });
  }
  return out;
}

const join = (a: Unit, b: Unit): Unit => ({ text: a.text + b.text, wordLike: a.wordLike || b.wordLike, from: a.from, to: b.to });

/** Puts fillers the segmenter broke apart (えっ|と) back together, and small kana back onto their word. */
function mend(list: Unit[]): Unit[] {
  const known = new Set(FILLERS.ja!.always);
  const out: Unit[] = [];
  for (let i = 0; i < list.length; i++) {
    let unit = list[i]!;
    for (let n = 3; n >= 2; n--) {
      const part = list.slice(i, i + n);
      if (part.length === n && part.every((u) => u.wordLike) && known.has(normWord(part.map((u) => u.text).join("")))) {
        unit = part.reduce(join);
        i += n - 1;
        break;
      }
    }
    const prev = out[out.length - 1];
    if (prev?.wordLike && TRAILING_KANA.test(unit.text)) out[out.length - 1] = join(prev, unit);
    else out.push(unit);
  }
  return out;
}

/**
 * WhisperX times Japanese one character at a time. This joins the characters
 * into words, with punctuation on the word before it (as English words carry
 * theirs). A word runs from the start of its first spoken character to the end
 * of its last one, punctuation included: the aligner often leaves the tail of a
 * word's sound under the mark after it (えっと、). Ids are renumbered.
 */
export function groupJapaneseWords(words: EngineWord[]): Word[] {
  const runs: EngineWord[][] = [];
  for (const w of words) {
    const run = runs[runs.length - 1];
    const prev = run?.[run.length - 1];
    if (prev && prev.seg === w.seg && !w.spaced && w.startUs - prev.endUs <= WORD_GAP_US) run!.push(w);
    else runs.push([w]);
  }
  const out: Word[] = [];
  for (const run of runs) {
    const groups: EngineWord[][] = [];
    // Opening brackets and quotes wait for the word they open.
    let held: EngineWord[] = [];
    for (const u of mend(units(run))) {
      const parts = run.slice(u.from, u.to + 1);
      const last = groups[groups.length - 1];
      if (!u.wordLike && OPENING.test(u.text)) held.push(...parts);
      else if (!u.wordLike && last && !held.length) last.push(...parts);
      else {
        groups.push([...held, ...parts]);
        held = [];
      }
    }
    if (held.length) groups.push(held);
    for (const parts of groups) {
      const voiced = parts.filter((p) => /[\p{L}\p{N}]/u.test(p.text));
      const timed = voiced.length ? voiced : parts;
      const confs = timed.flatMap((p) => (p.conf === undefined ? [] : [p.conf]));
      const word: Word = { id: `w${out.length}`, text: parts.map((p) => p.text).join(""), startUs: timed[0]!.startUs, endUs: parts[parts.length - 1]!.endUs };
      const seg = parts[0]!.seg;
      if (seg !== undefined) word.seg = seg;
      if (confs.length) word.conf = Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 1000) / 1000;
      if (timed.every((p) => p.guessed)) word.guessed = true;
      out.push(word);
    }
  }
  return out;
}
