# archive mode

speaker-labelled transcription of single-track (mono) recordings, such as
the Superwhisper archive, where the speakers share one audio track. new OBS
recordings keep each speaker on a separate track and do not need this: use
`transcriber run` or the app.

it is Python because ECAPA speaker identification needs SpeechBrain and
torch. it runs as `transcriber archive …` only on hosts that set
`my.transcription.archive.enable` (no host does yet: torch is large, and the
archive host is undecided).

## boundaries

- whisper.cpp handles ASR, with Metal on darwin.
- Silero identifies speech, not speakers.
- known OBS tracks provide reliable speaker labels.
- mono recordings use closed-set ECAPA identification: each segment's
  voiceprint is compared with enrolled profiles and labelled only on a clear
  match. short, low-similarity, and low-margin segments remain `unknown`.
  this is identification among known people, not diarization.
- profiles without model-revision metadata (such as the legacy
  `igor-pt-clean`) are accepted but every run that uses them is marked for
  review. a legacy profile labelled zero segments in an 2026-08 run; re-check
  or re-enroll it against the pinned model before relying on it.
- raw ASR is retained. QC flags suspicious output rather than deleting it.
- `complete.json` is written last. its presence means artifact validation
  finished, not that humans approved the transcript.

## bootstrap

```bash
transcriber archive models fetch    # ASR + VAD (shared with transcriber) and the pinned ECAPA model
transcriber archive doctor
```

models are revision-pinned and verified in `~/.cache/whisper.cpp`
(`TRANSCRIBER_ARCHIVE_MODEL_DIR`). downloads are explicit, never part of
activation.

## profiles

enroll from isolated, single-speaker audio:

```bash
transcriber archive profile enroll <name> \
  "/path/to/isolated-track.wav" \
  --language pt \
  --source-note "verified isolated OBS track"
```

the pipeline samples non-silent three-second windows and writes a durable
centroid under `01_files/_utilities/speaker-profiles`.

## transcription

mono archive audio requires at least two profiles:

```bash
transcriber archive transcribe mono \
  "01_files/superwhisper/recordings/<id>/output.opus" \
  --language pt \
  --profile "<name>=01_files/_utilities/speaker-profiles/<name>.ecapa.json"
```

known-track OBS recordings use absolute ffprobe stream indexes:

```bash
transcriber archive transcribe tracks "00_inbox/session.mkv" \
  --language en \
  --track <name>=2 \
  --track <name>=3
```

each source/configuration/model fingerprint gets an immutable output directory
under `02_temp/transcriber-archive/<recording>/<fingerprint>/`.

## verification

```bash
python3 -m unittest -v test_archive.py    # from this directory
```

`checks.<system>.transcriber-archive` runs the same suite in nix.
