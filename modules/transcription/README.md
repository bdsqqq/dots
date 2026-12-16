# transcription

`my.transcription.enable` puts `transcriber` on PATH. it runs node on the live
[`packages/transcriber`](../../packages/transcriber/README.md) checkout, so
edits there apply at the next `transcriber stop` / server start, with no
rebuild or activation.

## what nix provides

- `whisper-cpp` and `ffmpeg` on PATH, ahead of any Homebrew copy.
  darwin builds use Metal; linux is CPU-only (nixpkgs' default, cached).
- the `transcriber` launcher (node + the live `desktop/core/cli.ts`).
- an activation step that runs `pnpm install --frozen-lockfile` and
  `pnpm run build:web` in the package. a failure prints the manual command
  and does not abort activation.

## the mac app

`transcriber-app install` builds Transcriber.app from this checkout and links
it into `~/Applications` (`transcriber-app uninstall` removes the link). the
app is never part of a host's system closure, so a broken or slow app build
cannot fail activation; the previous app stays in place until a build
succeeds. only the Swift shell and icons are in the build (nixpkgs swift +
the macOS 26 SDK, no Xcode, ad-hoc `rcodesign`). its engine is this host's
`transcriber`, so engine and page edits need no app rebuild; rerun
`transcriber-app install` after changing `desktop/native` or `desktop/icon`.

CI builds `checks.aarch64-darwin.transcriber` (the vitest suite) and
`checks.aarch64-darwin.transcriber-app` on every push.

## archive mode

`transcriber archive …` runs the Python ECAPA pipeline for mono recordings
(see [`packages/transcriber/archive`](../../packages/transcriber/archive/README.md)).
it pulls in torch, so it is opt-in per host:

```nix
my.transcription.archive.enable = true;
my.transcription.archive.defaultProfiles = [ "name=/path/to/name.ecapa.json" ];
```

no host enables it yet. CI runs its unit tests as `checks.<system>.transcriber-archive`.

## what nix does not do

- models are never downloaded during activation. run
  `transcriber models fetch` once per host (about 1.6 GB, sha256-pinned) and
  `transcriber models verify` to check them. they live in
  `~/.cache/whisper.cpp` (`TRANSCRIBER_MODEL_DIR` overrides).
- settings, speaker names, and vocabulary live in the app's private
  `config.json` (`transcriber config` prints its path), not in this repo.
  transcripts are written beside the recording (`session.mkv` → `session.md`);
  a configurable output folder/naming rule is not implemented yet.

## use

```sh
transcriber check                 # tools and model files
transcriber run <recording>...    # transcribe now; prints each transcript's path
transcriber open                  # the queue in a browser
transcriber mcp                   # the same operations for agents, over stdio
```
