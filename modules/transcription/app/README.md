# audio transcription nodes

compose audio and text, not execution manifests. file paths and outputs from
`splitTracks` fit the same audio socket. the functions are the node contracts;
this module does not include a visual editor or a general workflow engine.

```mermaid
flowchart LR
  A[audio file] --> S[splitTracks]
  A --> D[transcribe directly]
  S -->|mic audio| T1[transcribe]
  S -->|desktop audio| T2[transcribe]
  M[model] --> D
  M --> T1
  M --> T2
  L[language] --> D
  L --> T1
  L --> T2
  T1 --> N1[labelSpeaker: ana]
  T2 --> N2[labelSpeaker: bruno]
  N1 --> C[combine]
  N2 --> C
  C --> R[render]
  D --> R
```

## direct audio

```ts
import { transcribe, whisperCpp, render } from "transcriber";

const model = whisperCpp();
const text = await transcribe({
  audio: "/path/to/session.mkv",
  model,
  language: "pt",
  vocabulary: ["quokka"],
});
const markdown = render(text);
```

`model` defaults to local whisper.cpp / large-v3-turbo; `language` defaults to
`pt`. use `auto` for language detection. another model implements the
`TranscriptionModel` callable contract. vocabulary is a recognition hint, not
a promise of exact spelling and not an automatic find-and-replace rule.

for a multitrack file, direct transcription uses the default audio stream,
falling back to the first audio stream. it does not mix all streams: OBS often
already records a mixed track alongside isolated tracks. split explicitly to
transcribe isolated tracks instead.

## split and connect

```ts
import {
  splitTracks, transcribe, labelSpeaker, combine, render, whisperCpp,
} from "transcriber";

const tracks = await splitTracks("/path/to/session.mkv");
const mic = tracks.find((track) => track.name === "my mic");
const desktop = tracks.find((track) => track.name === "desktop audio");
if (!mic || !desktop) throw new Error("expected isolated OBS tracks");

const settings = { model: whisperCpp(), language: "pt", vocabulary: ["quokka"] };
// sequential recognition avoids running two large models on the same GPU.
const ana = labelSpeaker(await transcribe({ ...settings, audio: mic }), "ana");
const bruno = labelSpeaker(await transcribe({ ...settings, audio: desktop }), "bruno");
const markdown = render(combine(ana, bruno));
```

`splitTracks` returns every audio track in source order, with its title or a
fallback name. it neither extracts audio eagerly nor guesses speaker identity.
`labelSpeaker` means the caller knows who is on a track; it does not identify
voices or separate speakers on mixed audio.

source timing travels internally with the audio. extraction pads delayed
tracks from source time zero; recognition restores clip offsets. `combine`
sorts chronologically without removing legitimate overlap, and rejects text
from different recordings or text that has lost its timeline association.

| node | input sockets | output socket |
| --- | --- | --- |
| `audio` | file path | audio |
| `splitTracks` | audio or file path | audio tracks |
| `transcribe` | audio, model, language, optional vocabulary | timestamped text + review notes |
| `labelSpeaker` | timestamped text, speaker name | speaker-labeled text |
| `combine` | timestamped texts from the same recording | chronological text + review notes |
| `render` | timestamped text | markdown string |

model adapters receive a normalized 16 khz mono wav path, language, and
vocabulary. they return ordered `{ start, end, text, speaker? }` segments and
`{ start, end, reason }` review notes, in seconds from the beginning of that
wav. runtime validation rejects malformed, unordered, or out-of-bounds output.

## recognition and artifacts

raw recognition JSON, speech-detection logs, recognition commands, normalized
audio, and intermediate transcripts stay in ignored `runs/` directories.
`TRANSCRIPTION_ARTIFACT_DIRECTORY` changes their location. they contain private
audio/text; do not publish them.

whisper uses standalone speech detection, padded source-timed clips, forced
language (unless `auto`), and no carried decoding context. suspicious repetitions
and subtitle credits are flagged, not silently rewritten. the explicit detector
parser uses the diagnostic `VAD segment` lines in seconds, not the stdout
`Speech segment` summary in centiseconds. output-format changes fail rather
than silently returning an empty transcript.

## verification

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm exec vitest run
```

`typecheck` covers the socket API, the desktop engine, and the page. the code runs
directly under node's type stripping, so it avoids TypeScript-only runtime syntax
(`erasableSyntaxOnly`) and imports relative modules with their `.ts` extension. tests exercise real ffmpeg
extraction/track delays and a controlled recognition adapter; they do not
measure speech-recognition accuracy.

`pnpm run test:smoke` explicitly runs real inference on macOS `say` synthetic
speech (Samantha voice must already be installed). it asserts nonempty speech
recognition, twelve seconds of preserved leading silence, and two seconds of
inter-track delay. it does not use private recordings or download models.

the queue app, server, CLI, and MCP interface live in [`desktop/`](desktop/README.md).
