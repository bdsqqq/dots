import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireProcess } from "./process.ts";
import { combine, labelSpeaker, render, splitTracks, transcribe, whisperCpp } from "./transcription.ts";

// Explicit opt-in: real local inference on public synthetic speech, never private recordings.
const root = fileURLToPath(new URL("../runs/", import.meta.url));
await mkdir(root, { recursive: true });
const work = await mkdtemp(join(root, "smoke-"));
const speech = join(work, "speech.aiff");
const wav = join(work, "speech.wav");
const recording = join(work, "tracks.mkv");
await requireProcess(["say", "-v", "Samantha", "-o", speech,
  "Hello Robin. This is a recording for testing transcription. We are keeping the original timestamps."]);
await requireProcess(["ffmpeg", "-v", "error", "-n", "-i", speech, "-af", "adelay=12000:all=1", "-ar", "16000", "-ac", "1", wav]);
await requireProcess(["ffmpeg", "-v", "error", "-n", "-i", wav, "-itsoffset", "2", "-i", wav,
  "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-metadata:s:a:0", "title=my mic",
  "-metadata:s:a:1", "title=desktop audio", recording]);
const model = whisperCpp();
const settings = { model, language: "en", vocabulary: ["quokka"] };
const direct = await transcribe({ ...settings, audio: recording });
const [mic, desktop] = await splitTracks(recording);
assert(mic && desktop);
const ana = labelSpeaker(await transcribe({ ...settings, audio: mic }), "ana");
const bruno = labelSpeaker(await transcribe({ ...settings, audio: desktop }), "bruno");
for (const text of [direct, ana, bruno]) {
  assert(text.segments.length > 0, "speech fixture must produce nonempty recognition");
  assert(text.segments.map((segment) => segment.text).join(" ").toLowerCase().includes("transcription"));
}
const first = direct.segments[0]!.start;
assert(first > 11 && first < 13, "leading silence must not compress the timeline");
const delay = bruno.segments[0]!.start - ana.segments[0]!.start;
assert(Math.abs(delay - 2) < 0.15, "split tracks must retain their two-second source delay");
const combined = combine(ana, bruno);
assert.equal(combined.segments.length, ana.segments.length + bruno.segments.length);
await writeFile(join(work, "direct.md"), render(direct));
await writeFile(join(work, "split.md"), render(combined));
const report = {
  passed: true,
  codeSha256: createHash("sha256").update(await readFile(new URL("./transcription.ts", import.meta.url))).digest("hex"),
  model: model.name,
  segments: { direct: direct.segments.length, ana: ana.segments.length, bruno: bruno.segments.length },
  firstSpeechSeconds: first,
  trackDelaySeconds: delay,
  artifacts: work,
};
await writeFile(join(work, "verification.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
