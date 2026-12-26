import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type } from "arktype";
import { requireProcess } from "./process.ts";

const audioSocket = Symbol("audio");

/** file and split-track outputs share this socket; extraction stays internal. */
export type Audio = { readonly [audioSocket]: true; readonly name: string };
export type AudioInput = string | Audio;
type AudioSource = { path: string; stream?: number };
const sources = new WeakMap<Audio, AudioSource>();
const timelines = new WeakMap<Transcript, string>();

export type TextSegment = {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly speaker?: string;
};
export type ReviewNote = { readonly start: number; readonly end: number; readonly reason: string };
export type Transcript = {
  readonly segments: readonly TextSegment[];
  readonly review: readonly ReviewNote[];
};

/** adapters receive normalized 16 khz mono wav; returned times are wav-relative seconds. */
export type TranscriptionModel = {
  readonly name: string;
  transcribe(input: {
    audio: string;
    language: string;
    vocabulary: readonly string[];
  }): Promise<Transcript>;
};

const probeSchema = type({
  streams: type({
    index: "number.integer >= 0",
    codec_type: "string",
    "tags?": { "title?": "string" },
    "disposition?": { "default?": "number" },
  }).array(),
});
const transcriptSchema = type({
  segments: type({ start: "number", end: "number", text: "string", "speaker?": "string" }).array(),
  review: type({ start: "number", end: "number", reason: "string" }).array(),
});

function socket(source: AudioSource, name: string): Audio {
  const value: Audio = Object.freeze({ [audioSocket]: true as const, name });
  sources.set(value, source);
  return value;
}

export function audio(path: string): Audio {
  return socket({ path: resolve(path) }, basename(path));
}

function sourceOf(input: AudioInput): AudioSource {
  const value = typeof input === "string" ? audio(input) : input;
  const source = sources.get(value);
  if (!source) throw new Error("expected audio from audio() or splitTracks()");
  return source;
}

async function audioStreams(path: string) {
  const result = await requireProcess(["ffprobe", "-v", "error", "-show_streams", "-of", "json", path]);
  const probe = probeSchema.assert(JSON.parse(result.stdout));
  const streams = probe.streams.filter((stream) => stream.codec_type === "audio");
  if (!streams.length) throw new Error(`no audio tracks: ${path}`);
  return streams;
}

/** preserves every audio track, in source order; no OBS-specific role guessing. */
export async function splitTracks(input: AudioInput): Promise<readonly Audio[]> {
  const source = sourceOf(input);
  if (source.stream !== undefined) return [typeof input === "string" ? audio(input) : input];
  return (await audioStreams(source.path)).map((stream, index) => socket(
    { path: source.path, stream: stream.index },
    stream.tags?.title ?? `track ${index + 1}`,
  ));
}

function validateTranscript(value: unknown, duration?: number): Transcript {
  const result = transcriptSchema.assert(value);
  for (const item of [...result.segments, ...result.review]) {
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.start < 0 || item.end <= item.start
      || (duration !== undefined && item.end > duration + 0.001)) {
      throw new Error(`invalid transcript interval: ${item.start}–${item.end}`);
    }
  }
  for (let index = 1; index < result.segments.length; index++) {
    if (result.segments[index]!.start < result.segments[index - 1]!.start) {
      throw new Error("model returned unordered transcript segments");
    }
  }
  return result;
}

function wavDuration(wav: Buffer): number {
  // ffmpeg may include LIST metadata, so never assume a fixed 44-byte header.
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("expected a PCM wav");
  }
  let byteRate = 0;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const name = wav.toString("ascii", offset, offset + 4);
    const bytes = wav.readUInt32LE(offset + 4);
    if (offset + 8 + bytes > wav.length) throw new Error("truncated wav");
    if (name === "fmt ") byteRate = wav.readUInt32LE(offset + 16);
    if (name === "data" && byteRate) return bytes / byteRate;
    offset += 8 + bytes + (bytes % 2);
  }
  throw new Error("wav has no PCM data");
}

/**
 * a file plugs in directly. for multitrack containers this uses the default
 * audio stream (or first audio stream), not a sum of every track: OBS often
 * already includes a mixed track. use splitTracks() to select isolated audio.
 */
export async function transcribe(input: {
  audio: AudioInput;
  model?: TranscriptionModel;
  language?: string;
  vocabulary?: readonly string[];
}): Promise<Transcript> {
  const language = input.language ?? "pt";
  if (!language.trim()) throw new Error("language must not be empty; use auto for detection");
  const source = sourceOf(input.audio);
  const path = await realpath(source.path);
  const streams = await audioStreams(path);
  const stream = source.stream ?? streams.find((item) => item.disposition?.default === 1)?.index ?? streams[0]!.index;
  if (!streams.some((item) => item.index === stream)) throw new Error(`missing audio stream ${stream}`);
  const root = process.env.TRANSCRIPTION_ARTIFACT_DIRECTORY
    ?? fileURLToPath(new URL("../runs/", import.meta.url));
  await mkdir(root, { recursive: true });
  const work = await mkdtemp(join(root, "transcription-"));
  const wav = join(work, "audio.wav");
  // padding from source time zero preserves inter-track delays when combining.
  await requireProcess(["ffmpeg", "-v", "error", "-n", "-copyts", "-start_at_zero", "-i", path,
    "-map", `0:${stream}`, "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
  const model = input.model ?? whisperCpp();
  const vocabulary = input.vocabulary ?? [];
  await writeFile(join(work, "run.json"), JSON.stringify({ source: path, stream, model: model.name, language, vocabulary }, null, 2));
  const duration = wavDuration(await readFile(wav));
  const result = validateTranscript(await model.transcribe({ audio: wav, language, vocabulary }), duration);
  await writeFile(join(work, "transcript.json"), JSON.stringify(result, null, 2));
  timelines.set(result, path);
  return result;
}

export function labelSpeaker(transcript: Transcript, speaker: string): Transcript {
  if (!speaker.trim()) throw new Error("speaker must not be empty");
  const result = validateTranscript({ ...transcript, segments: transcript.segments.map((segment) => ({ ...segment, speaker })) });
  const timeline = timelines.get(transcript);
  if (timeline) timelines.set(result, timeline);
  return result;
}

/** only combine branches of the same recording; unrelated recordings need alignment first. */
export function combine(...transcripts: readonly Transcript[]): Transcript {
  const origins = transcripts.map((transcript) => timelines.get(transcript));
  if (transcripts.length > 1 && (origins.some((origin) => !origin) || new Set(origins).size !== 1)) {
    throw new Error("cannot combine transcripts without a shared recording timeline");
  }
  const result = validateTranscript({
    segments: transcripts.flatMap((transcript) => [...transcript.segments]).sort((a, b) => a.start - b.start || a.end - b.end),
    review: transcripts.flatMap((transcript) => [...transcript.review]).sort((a, b) => a.start - b.start),
  });
  if (origins[0]) timelines.set(result, origins[0]);
  return result;
}

function timestamp(seconds: number): string {
  const milliseconds = Math.round(seconds * 1000);
  return `${String(Math.floor(milliseconds / 3600000)).padStart(2, "0")}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, "0")}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}.${String(milliseconds % 1000).padStart(3, "0")}`;
}

export function render(transcript: Transcript): string {
  validateTranscript(transcript);
  const review = transcript.review.length
    ? `## check against audio\n\n${transcript.review.map((note) => `- [${timestamp(note.start)}–${timestamp(note.end)}] ${note.reason}`).join("\n")}\n\n`
    : "";
  return `automatic transcription; not a word-for-word listening review.\n\n${review}## transcript\n\n${transcript.segments.map((segment) => `[${timestamp(segment.start)}–${timestamp(segment.end)}] ${segment.speaker ? `**${segment.speaker}:** ` : ""}${segment.text}`).join("\n\n")}\n`;
}

const whisperOutput = type({ transcription: type({
  text: "string",
  offsets: { from: "number", to: "number" },
}).array() });

/** local adapter; standalone speech detection keeps source gaps out of decoding. */
export function whisperCpp(options: {
  model?: string;
  speechDetector?: string;
} = {}): TranscriptionModel {
  const cache = join(process.env.HOME ?? "", ".cache/whisper.cpp");
  const model = resolve(options.model ?? join(cache, "ggml-large-v3-turbo.bin"));
  const detector = resolve(options.speechDetector ?? join(cache, "ggml-silero-v6.2.0.bin"));
  return {
    name: `whisper.cpp:${model}`,
    async transcribe(input) {
      const work = dirname(input.audio);
      const duration = wavDuration(await readFile(input.audio));
      const detected = await requireProcess(["whisper-vad-speech-segments", "-f", input.audio, "-vm", detector,
        "--vad-threshold", "0.5", "--vad-min-speech-duration-ms", "250", "--vad-min-silence-duration-ms", "650", "--vad-speech-pad-ms", "250"]);
      const log = detected.stdout + "\n" + detected.stderr;
      await writeFile(join(work, "speech-detection.log"), log);
      // The diagnostic “VAD segment” lines use seconds; the separate stdout
      // “Speech segment” summary uses centiseconds. Never infer units from duration.
      const regions = [...log.matchAll(/VAD segment \d+: start = ([\d.]+), end = ([\d.]+)/g)]
        .map((match) => ({ start: Number(match[1]), end: Number(match[2]) }));
      const count = /Final speech segments after filtering: (\d+)/.exec(log);
      if (!count || Number(count[1]) !== regions.length) throw new Error("unrecognized speech detector output");
      const merged: { start: number; end: number }[] = [];
      for (const region of regions) {
        if (region.start < 0 || region.end <= region.start || region.end > duration + 1) throw new Error("invalid speech detector interval");
        const start = Math.max(0, region.start - 0.35), end = Math.min(duration, region.end + 0.35);
        const previous = merged.at(-1);
        if (previous && start - previous.end <= 8) previous.end = Math.max(previous.end, end);
        else merged.push({ start, end });
      }
      const clips: { path: string; start: number; end: number }[] = [];
      for (const region of merged) {
        for (let start = region.start; start < region.end; start += 90) {
          const end = Math.min(start + 90, region.end);
          const path = join(work, `clip-${clips.length}.wav`);
          await requireProcess(["ffmpeg", "-v", "error", "-n", "-ss", String(start), "-i", input.audio,
            "-t", String(end - start), "-c:a", "pcm_s16le", path]);
          clips.push({ path, start, end });
        }
      }
      if (!clips.length) return { segments: [], review: [] };
      const command = ["whisper-cli", "-m", model, "-l", input.language, "-mc", "0", "-bo", "5", "-bs", "5", "-nf", "-ojf",
        ...(input.vocabulary.length ? ["--prompt", input.vocabulary.join(", ")] : []), "-f", ...clips.map((clip) => clip.path)];
      await writeFile(join(work, "recognition-command.json"), JSON.stringify(command, null, 2));
      const recognized = await requireProcess(command);
      await writeFile(join(work, "recognition.log"), recognized.stdout + "\n" + recognized.stderr);
      const segments: TextSegment[] = [], review: ReviewNote[] = [];
      for (const clip of clips) {
        const result = whisperOutput.assert(JSON.parse(await readFile(clip.path + ".json", "utf8")));
        const before = segments.length;
        for (const item of result.transcription) {
          const text = item.text.trim();
          if (!text) continue;
          const start = clip.start + item.offsets.from / 1000;
          const rawEnd = clip.start + item.offsets.to / 1000;
          if (!Number.isFinite(start) || !Number.isFinite(rawEnd) || start < clip.start || rawEnd < start) throw new Error("invalid recognition offsets");
          const end = Math.min(rawEnd, clip.end);
          if (end <= start) {
            review.push({ start: clip.start, end: clip.end, reason: `zero-duration recognition omitted: ${text}` });
            continue;
          }
          if (rawEnd > clip.end) review.push({ start, end, reason: "recognition timestamp bounded to speech clip" });
          if (/(.{8,}?)\1{2,}|Amara\.org|legendas?\b|subscribe|inscreva.se/i.test(text)) {
            review.push({ start, end, reason: `possible recognition artifact: ${text}` });
          }
          segments.push({ start, end, text });
        }
        if (segments.length === before) {
          review.push({ start: clip.start, end: clip.end, reason: "speech detected but no usable text recognized" });
        }
      }
      segments.sort((a, b) => a.start - b.start || a.end - b.end);
      return validateTranscript({ segments, review }, duration);
    },
  };
}
