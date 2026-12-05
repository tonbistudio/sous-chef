import { describe, expect, it } from "vitest";
import { applyTransaction, captionCues, compile, createProject, fillerSet, groupJapaneseWords, hasCjk, joinWords, textWidth, parseLanguage, roughCut, searchSequence, sequence, type EngineWord, type Op, type Project, type Transcript, type Word } from "../src/index";

const S = 1_000_000;
let n = 0;
function apply(p: Project, ops: Op[]): Project {
  return applyTransaction(p, { id: `t${++n}`, baseRevision: p.revision, by: "user", summary: "", ops }, { newId: (x) => `${x}${++n}` }).project;
}

/** Words 0.3 s long, 0.05 s apart; "|1" inserts a pause of that many seconds. */
function speak(text: string, language?: string): Transcript {
  let t = 0.5 * S;
  const words: Word[] = [];
  for (const tok of text.split(/\s+/)) {
    if (tok.startsWith("|")) {
      t += Number(tok.slice(1)) * S;
      continue;
    }
    words.push({ id: `w${words.length}`, text: tok, startUs: t, endUs: t + 0.3 * S });
    t += 0.35 * S;
  }
  return { schema: 1, engine: "test", model: "test", ...(language ? { language } : {}), words, silences: [] };
}

function project(t: Transcript): Project {
  return apply(createProject(), [
    { op: "media.add", media: { id: "m1", path: "a.mp4", kind: "video", durationUs: t.words[t.words.length - 1]!.endUs + S, probe: { hasVideo: true, hasAudio: true } } as never },
    { op: "clip.add", trackId: "main", mediaId: "m1", id: "c1" },
  ]);
}

function cuts(text: string, language?: string, options = {}) {
  const t = speak(text, language);
  return roughCut(project(t), { m1: t }, { silences: false, ...options });
}
const fillers = (text: string, language?: string, options = {}) => cuts(text, language, options).filter((s) => s.kind === "filler").map((s) => s.label.replace(/^Filler: "(.*)"$/, "$1"));
const retakes = (text: string, language = "ja") => cuts(text, language).filter((s) => s.kind === "retake").map((s) => s.label);

/** The characters of a sentence as WhisperX times them: one "word" each. */
function chars(text: string, seg = 0, startUs = 0): EngineWord[] {
  return [...text].map((c, i) => ({ id: `w${i}`, text: c, startUs: startUs + i * 100_000, endUs: startUs + i * 100_000 + 80_000, seg, conf: 0.5 }));
}
const grouped = (words: EngineWord[]) => groupJapaneseWords(words).map((w) => w.text);

describe("language codes", () => {
  it("takes WhisperX codes in any case and refuses anything else", () => {
    expect(parseLanguage(" JA ")).toBe("ja");
    expect(parseLanguage("yue")).toBe("yue");
    for (const bad of ["", "japanese", "ja-JP", "--help", 3, null, undefined]) expect(parseLanguage(bad)).toBeNull();
  });
});

describe("fillers by language", () => {
  it("cuts drawn-out Japanese hesitations wherever they are", () => {
    expect(fillers("えー、 今日は えっと 設定を うーん 開きます。 あのー これです。", "ja")).toEqual(["えー、", "えっと", "うーん", "あのー"]);
    expect(fillers("えーーー、 こんにちは。 えぇ、 押します。", "ja")).toEqual(["えーーー、", "えぇ、"]);
  });

  it("cuts あの, その and ええ only when set off from the speech", () => {
    expect(fillers("画面の、 あの、 開き方です。", "ja")).toEqual(["あの、"]);
    expect(fillers("それで、 その |0.5 開き方です。", "ja")).toEqual(["その"]);
    expect(fillers("ええ、 押します。", "ja")).toEqual(["ええ、"]);
    // "That person", "after that", "yes it is": ordinary words.
    expect(fillers("あの 人は その 本を 読みました。", "ja")).toEqual([]);
    expect(fillers("それは、 その、まあ後で", "ja")).toEqual([]);
    expect(fillers("見ます。 その 後で 押します。", "ja")).toEqual([]);
    expect(fillers("これは ええ 感じです。", "ja")).toEqual([]);
  });

  it("never cuts まあ", () => {
    expect(fillers("まあ、 いいでしょう。", "ja")).toEqual([]);
  });

  it("keeps English as it was, with or without a recorded language", () => {
    expect(fillers("So um we uh build it.")).toEqual(["um", "uh"]);
    expect(fillers("So um we uh build it.", "en")).toEqual(["um", "uh"]);
    expect(fillers("So えー we build it.", "en")).toEqual([]);
  });

  it("has no list for a language named like a property of every object", () => {
    for (const name of ["toString", "constructor", "__proto__"]) expect(fillerSet(name)).toEqual({ always: [], setOff: [] });
  });

  it("cuts nothing in a language without a list, unless the request names the words", () => {
    expect(fillers("Er kommt um acht.", "de")).toEqual([]);
    expect(fillers("Er kommt halt um acht.", "de", { fillers: ["halt"] })).toEqual(["halt"]);
  });
});

describe("Japanese restarts", () => {
  it("removes the first attempt of a restarted line", () => {
    expect(retakes("今日は、 設定 画面 の、 あの、 設定 画面 の 開き 方を 説明します。")).toEqual(['Repeated: "設定画面の、あの、"']);
  });

  it("leaves two phrases that share their grammar alone", () => {
    expect(retakes("ファイル を 開い て、 フォルダ を 開い て、 終わり です。")).toEqual([]);
  });
});

describe("grouping Japanese characters into words", () => {
  it("joins characters into words, with punctuation on the word before", () => {
    expect(grouped(chars("今日は、設定画面の、あの、開き方を説明します。"))).toEqual(["今日", "は、", "設定", "画面", "の、", "あの、", "開き", "方", "を", "説明", "し", "ます。"]);
  });

  it("keeps fillers whole", () => {
    expect(grouped(chars("えぇ、こんにちは。"))).toEqual(["えぇ、", "こんにちは。"]);
    expect(grouped(chars("えっと、右"))).toEqual(["えっと、", "右"]);
  });

  it("times a word from its first spoken character to its last, punctuation included", () => {
    const [first, second] = groupJapaneseWords(chars("今日、は"));
    expect(first).toMatchObject({ id: "w0", text: "今日、", startUs: 0, endUs: 280_000, seg: 0, conf: 0.5 });
    expect(second).toMatchObject({ id: "w1", text: "は", startUs: 300_000, endUs: 380_000 });
  });

  it("does not join across a segment, a long gap or a space", () => {
    expect(grouped([...chars("今", 0), ...chars("日", 1, 100_000)])).toEqual(["今", "日"]);
    expect(grouped([...chars("今"), ...chars("日", 0, 2_000_000)])).toEqual(["今", "日"]);
    const latin = chars("VSCode");
    latin[2]!.spaced = true;
    expect(grouped(latin)).toEqual(["VS", "Code"]);
  });

  it("puts an opening bracket on the word it opens and loses no text", () => {
    const text = "「設定」を押す。（以上）";
    const out = grouped(chars(text));
    expect(out.join("")).toBe(text);
    expect(out[0]).toBe("「設定」");
  });
});

describe("Japanese text", () => {
  it("is written without spaces between its words, English with them", () => {
    expect(joinWords(["設定", "画面", "の"])).toBe("設定画面の");
    expect(joinWords(["VS", "Code", "を", "開く"])).toBe("VS Code を開く");
    expect(joinWords(["open", "it."])).toBe("open it.");
  });

  it("does not take Korean or private-use characters for Japanese", () => {
    expect(hasCjk("한국어 텍스트")).toBe(false);
    expect(hasCjk("\uE000")).toBe(false);
    expect(joinWords(["한국어", "텍스트"])).toBe("한국어 텍스트");
    // The edges of the punctuation and full-width ranges.
    for (const c of ["\u3000", "\u303F", "\u30FC", "\uFF00", "\uFF60"]) expect(hasCjk(c)).toBe(true);
    for (const c of ["\u2FFF", "\uFFA0", "\uAC00"]) expect(hasCjk(c)).toBe(false);
  });

  it("reads whole characters beyond the basic plane at a word boundary", () => {
    expect(joinWords(["𠮷", "野"])).toBe("𠮷野");
    expect(joinWords(["野", "𠮷"])).toBe("野𠮷");
    expect(textWidth("𠮷野")).toBe(4);
  });

  it("makes captions that fit the picture", () => {
    const t = speak(Array(30).fill("画面").join(" "), "ja");
    const p = apply(project(t), [{ op: "settings.set", settings: { captions: { enabled: true, maxWords: 20 } } }]);
    const cues = captionCues(p, { m1: t }, compile(p));
    expect(cues.every((c) => !c.text.includes(" ") && c.text.length <= 23)).toBe(true);
  });

  it("is searched across word boundaries", () => {
    const t = speak("今日は 設定 画面 の 開き 方", "ja");
    const seq = sequence(project(t), { m1: t });
    expect(searchSequence(seq, "設定画面")).toEqual([[2, 3]]);
    expect(searchSequence(seq, "面の開")).toEqual([[3, 5]]);
  });
});
