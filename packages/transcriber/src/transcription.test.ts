import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile, chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requireProcess } from "./process.ts";
import { audio, combine, labelSpeaker, render, splitTracks, transcribe, whisperCpp, type Transcript, type TranscriptionModel } from "./transcription.ts";

let root: string;
let recording: string;
let otherRecording: string;
const originalArtifacts = process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "audio-nodes-test-"));
  process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY = join(root, "artifacts");
  recording = join(root, "two tracks with spaces.mkv");
  otherRecording = join(root, "other.wav");
  await requireProcess(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
    "-itsoffset", "0.5", "-f", "lavfi", "-i", "sine=frequency=880:duration=1.5",
    "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-metadata:s:a:0", "title=my mic",
    "-metadata:s:a:1", "title=desktop audio", "-disposition:a:0", "default", recording]);
  await requireProcess(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", otherRecording]);
});
afterAll(async () => {
  if (originalArtifacts === undefined) delete process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY;
  else process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY = originalArtifacts;
  await rm(root, { recursive: true, force: true });
});

function result(text = "hello", start = 0, end = 1): Transcript {
  return { segments: [{ start, end, text }], review: [] };
}
const fakeModel: TranscriptionModel = { name: "fixture", async transcribe() { return result(); } };

function pcm(wav: Buffer): Buffer {
  for (let offset = 12; offset + 8 <= wav.length;) {
    const bytes = wav.readUInt32LE(offset + 4);
    if (wav.toString("ascii", offset, offset + 4) === "data") return wav.subarray(offset + 8, offset + 8 + bytes);
    offset += 8 + bytes + bytes % 2;
  }
  throw new Error("missing wav data");
}

test("direct file and split tracks use the same transcribe socket; options reach model", async () => {
  const tracks = await splitTracks(recording);
  expect(tracks.map((track) => track.name)).toEqual(["my mic", "desktop audio"]);
  expect(Object.keys(tracks[0]!)).toEqual(["name"]);
  let calls = 0;
  const model: TranscriptionModel = {
    name: "inspect prepared audio",
    async transcribe(input) {
      expect(input.language).toBe("en");
      expect(input.vocabulary).toEqual(["quokka"]);
      const data = pcm(await readFile(input.audio));
      // The delayed track must retain half a second of silence, not shift speech to zero.
      let onset = 0;
      while (onset * 2 < data.length && Math.abs(data.readInt16LE(onset * 2)) < 64) onset++;
      const onsetSeconds = onset / 16000;
      expect(onsetSeconds).toBeCloseTo(calls === 2 ? 0.5 : 0, 2);
      calls++;
      return result();
    },
  };
  const settings = { model, language: "en", vocabulary: ["quokka"] };
  await transcribe({ ...settings, audio: recording });
  await transcribe({ ...settings, audio: tracks[0]! });
  await transcribe({ ...settings, audio: tracks[1]! });
  expect(calls).toBe(3);
  expect(await splitTracks(tracks[0]!)).toEqual([tracks[0]!]);
});

test("label, combine and render preserve source timestamps and overlap", async () => {
  const [mic, desktop] = await splitTracks(audio(recording));
  const first = labelSpeaker(await transcribe({ audio: mic!, model: {
    name: "later", async transcribe() { return result("later", 0.7, 1.5); },
  } }), "ana");
  const second = labelSpeaker(await transcribe({ audio: desktop!, model: {
    name: "earlier", async transcribe() { return { ...result("earlier", 0.5, 1), review: [{ start: 0.5, end: 1, reason: "check name" }] }; },
  } }), "bruno");
  const transcript = combine(first, second);
  expect(transcript.segments.map((segment) => [segment.start, segment.speaker])).toEqual([[0.5, "bruno"], [0.7, "ana"]]);
  expect(render(transcript)).toContain("[00:00:00.500–00:00:01.000] **bruno:** earlier");
  expect(render(transcript)).toContain("check name");
  expect(first.segments[0]!.speaker).toBe("ana");
});

test("different recordings cannot be combined by accidentally matching timestamps", async () => {
  const first = await transcribe({ audio: recording, model: fakeModel });
  const second = await transcribe({ audio: otherRecording, model: fakeModel });
  expect(() => combine(first, second)).toThrow("shared recording timeline");
});

test("rejects invalid and out-of-bounds model output, rather than blessing it", async () => {
  for (const bad of [result("bad", -1, 1), result("bad", 0, 3), result("bad", 1, 1),
    { segments: [{ start: 0, end: NaN, text: "bad" }], review: [] },
    { segments: [{ start: 1, end: 2, text: "late" }, { start: 0, end: 1, text: "early" }], review: [] }]) {
    await expect(transcribe({ audio: recording, model: { name: "broken", async transcribe() { return bad; } } })).rejects.toThrow();
  }
});

test("silence is valid; missing audio and empty language fail", async () => {
  const empty = await transcribe({ audio: recording, model: { name: "silence", async transcribe() { return { segments: [], review: [] }; } } });
  expect(empty.segments).toEqual([]);
  await expect(transcribe({ audio: recording, language: "", model: fakeModel })).rejects.toThrow("language");
  const video = join(root, "video-only.mkv");
  await requireProcess(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:size=16x16:duration=1", "-an", video]);
  await expect(splitTracks(video)).rejects.toThrow("no audio");
});

test("whisper adapter uses seconds, restores clip offsets, forwards hints, retains raw output", async () => {
  const bin = join(root, "bin");
  await mkdir(bin);
  const detector = join(bin, "whisper-vad-speech-segments");
  // Deliberately include the conflicting centisecond summary from real whisper.cpp output.
  await writeFile(detector, '#!/bin/sh\necho "Final speech segments after filtering: 1" >&2\necho "VAD segment 0: start = 0.80, end = 1.20" >&2\necho "Speech segment 0: start = 80.00, end = 120.00"\n');
  await chmod(detector, 0o755);
  const recognizer = join(bin, "whisper-cli");
  await writeFile(recognizer, `#!/usr/bin/env node
const { writeFile } = await import("node:fs/promises");
const args = process.argv.slice(2);
if (args[args.indexOf("-l") + 1] !== "en") throw Error("language lost");
if (args[args.indexOf("--prompt") + 1] !== "quokka") throw Error("vocabulary lost");
for (const path of args.slice(args.indexOf("-f") + 1)) {
  await writeFile(path + ".json", JSON.stringify({transcription:[{text:"quokka",offsets:{from:100,to:300}}]}));
}
`);
  await chmod(recognizer, 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const transcript = await transcribe({ audio: recording, model: whisperCpp({ model: "fixture.bin", speechDetector: "fixture-vad.bin" }), language: "en", vocabulary: ["quokka"] });
    expect(transcript.segments).toEqual([{ start: 0.55, end: 0.75, text: "quokka" }]);
    const raw = (await readdir(join(root, "artifacts"), { recursive: true })).find((path) => path.endsWith("clip-0.wav.json"));
    expect(raw).toBeDefined();
    expect(await readFile(join(root, "artifacts", raw!), "utf8")).toContain("quokka");
    const model = whisperCpp({ model: "fixture.bin", speechDetector: "fixture-vad.bin" });
    await writeFile(recognizer, '#!/usr/bin/env node\nconst { writeFile } = await import("node:fs/promises");\nconst args = process.argv.slice(2);\nfor (const path of args.slice(args.indexOf("-f") + 1)) await writeFile(path + ".json", JSON.stringify({transcription:[]}));\n');
    const emptySpeech = await transcribe({ audio: recording, model });
    expect(emptySpeech.segments).toEqual([]);
    expect(emptySpeech.review[0]!.reason).toBe("speech detected but no usable text recognized");
    await writeFile(detector, '#!/bin/sh\necho "Final speech segments after filtering: 0" >&2\n');
    expect((await transcribe({ audio: recording, model })).segments).toEqual([]);
    await writeFile(detector, '#!/bin/sh\necho "unrecognized new detector format"\n');
    await expect(transcribe({ audio: recording, model })).rejects.toThrow("unrecognized speech detector output");
    await writeFile(detector, '#!/bin/sh\necho "Final speech segments after filtering: 1" >&2\necho "VAD segment 0: start = 80.00, end = 120.00" >&2\n');
    await expect(transcribe({ audio: recording, model })).rejects.toThrow("invalid speech detector interval");
  } finally {
    process.env.PATH = path;
  }
});
