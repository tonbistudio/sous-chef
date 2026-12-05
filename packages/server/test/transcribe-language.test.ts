import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/http.js";
import { finalTranscript } from "../src/transcribe.js";

const TOKEN = randomBytes(16).toString("hex");
let tmp: string;
let server: RunningServer;
let pid: string;
const saved = { ...process.env };

async function api(method: string, url: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${server.port}${url}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** Starts a transcription and returns the transcript once it is written. */
async function transcribe(body: Record<string, unknown>) {
  const started = await api("POST", `/api/p/${pid}/transcribe`, body);
  expect(started.status).toBe(200);
  for (let i = 0; i < 200; i++) {
    const jobs = (await api("GET", `/api/p/${pid}/jobs`)).body.jobs as { id: string; state: string; error?: string }[];
    const job = jobs.find((j) => j.id === started.body.job.id)!;
    if (job.state !== "running") {
      expect(job.error).toBeUndefined();
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  const all = (await api("GET", `/api/p/${pid}/transcripts`)).body.transcripts;
  return all.m1 as { language: string; words: { text: string }[] };
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "sous-lang-"));
  const video = path.join(tmp, "take.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=size=320x180:rate=30:duration=2", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
  // Stands in for Python and WhisperX: writes the language it was asked for, with "今日" timed a character at a time.
  const sidecar = path.join(tmp, "fake-sidecar.mjs");
  writeFileSync(sidecar, `
    import { readFileSync, writeFileSync } from "node:fs";
    const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
    job.items.forEach((item, index) => {
      const words = [..."今日"].map((text, i) => ({ id: "w" + i, text, startUs: i * 200000, endUs: i * 200000 + 150000, seg: 0 }));
      writeFileSync(item.out, JSON.stringify({ schema: 1, engine: "fake", model: job.model, language: job.language, words }));
      console.log(JSON.stringify({ event: "done", index }));
    });
  `);
  Object.assign(process.env, { SOUS_CHEF_HOME: path.join(tmp, "home"), SOUS_CHEF_PYTHON: process.execPath, SOUS_CHEF_SIDECAR: sidecar });
  server = await startServer({ autoPrepare: false, token: TOKEN });
  pid = (await api("POST", "/api/projects/open", { path: path.join(tmp, "lang.sous"), create: true })).body.projectId;
  const added = await api("POST", `/api/p/${pid}/transactions`, { baseRevision: 0, by: "user", summary: "add", ops: [{ op: "media.add", media: { path: video, id: "m1" } }] });
  expect(added.status).toBe(200);
});

afterAll(async () => {
  await server.close();
  process.env = saved;
  rmSync(tmp, { recursive: true, force: true });
});

describe("transcription language", () => {
  it("is English unless set otherwise, and leaves the engine's words as they are", async () => {
    expect((await api("GET", "/api/preferences")).body.transcribeLanguage).toBe("en");
    const t = await transcribe({});
    expect(t.language).toBe("en");
    expect(t.words.map((w) => w.text)).toEqual(["今", "日"]);
  });

  it("follows the preference, and groups Japanese characters into words", async () => {
    expect((await api("POST", "/api/preferences", { transcribeLanguage: "JA" })).body.transcribeLanguage).toBe("ja");
    const t = await transcribe({ redo: true });
    expect(t.language).toBe("ja");
    expect(t.words.map((w) => w.text)).toEqual(["今日"]);
  });

  it("can be named for one request, and passes other codes through", async () => {
    expect((await transcribe({ redo: true, language: "fr" })).language).toBe("fr");
    expect((await api("GET", "/api/preferences")).body.transcribeLanguage).toBe("ja");
  });

  it("treats a body that is not an object as an empty one", async () => {
    for (const body of ["null", "3", '"ja"']) {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/p/${pid}/transcribe`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body });
      expect([body, res.status]).toEqual([body, 200]);
    }
  });

  it("refuses what is not a language code", async () => {
    expect((await api("POST", `/api/p/${pid}/transcribe`, { redo: true, language: "japanese" })).status).toBe(400);
    expect((await api("POST", "/api/preferences", { transcribeLanguage: "" })).status).toBe(400);
  });
});

describe("pauses in Japanese", () => {
  const raw = (language: string) => ({ schema: 1, engine: "t", model: "t", language, words: [{ id: "w0", text: "す", startUs: 1_000_000, endUs: 3_600_000, seg: 0 }] });
  const silences: [number, number][] = [[1_200_000, 3_700_000]];

  it("ends a word where a silence swallowed its end", () => {
    expect(finalTranscript(raw("ja"), silences).words[0]!.endUs).toBe(1_200_000);
  });

  it("leaves a silence the word carries on after, and other languages, alone", () => {
    expect(finalTranscript(raw("ja"), [[1_200_000, 2_000_000]]).words[0]!.endUs).toBe(3_600_000);
    // The word begins in the silence: its timing says nothing about where the sound ends.
    expect(finalTranscript(raw("ja"), [[900_000, 3_700_000]]).words[0]!.endUs).toBe(3_600_000);
    expect(finalTranscript(raw("en"), silences).words[0]!.endUs).toBe(3_600_000);
  });
});
