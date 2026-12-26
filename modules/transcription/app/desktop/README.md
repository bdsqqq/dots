# Transcriber

transcribes recordings locally with whisper.cpp. one small server on your Mac
holds the queue and the settings; the Mac app, a browser tab, the terminal and
an agent are all windows onto it. the app is a thin Swift shell; the engine and the
page run from this source tree, so editing them needs no app rebuild.

```text
 browser tab        Transcriber.app             agent              terminal
 (the page)         (the page in a web view     transcriber mcp    transcriber run | call | <op>
     │               + Dock, drops, alerts)          │                   │
     └──────── HTTP + event stream ─────┬────────────┴───────────────────┘
                                        ▼
              transcriber server   127.0.0.1, one per data folder
              queue on disk · settings · operations
                                        │ only while there is work
                                        ▼
              transcriber work  →  ffmpeg, whisper-vad-speech-segments, whisper-cli
```

## using it

- **double-click the app** to open the queue. the window is the same page a
  browser shows (File → Open in Browser, or `transcriber open`). settings are
  in the page (⌘,). there is no Save button: edits apply about 0.4 s after you
  stop typing, and the status line says "Applying…", "Applied", or
  "Not applied: <reason>". a rejected edit leaves the last good settings in
  effect and keeps what you typed.
- **drop recordings** on the window, on the Dock icon, or on the app in Finder,
  or press Add Recordings (⌘O). a launch used only for dropped files that run
  on their own stays windowless and quits about 6 s after they finish.
- **dropped files wait for you** (the default, "When files are dropped"):
  1. **Split Tracks** extracts every audio track into a small listening copy
     and shows each with its length and level, so a silent track is obvious.
  2. play each track, then type a name. names start from your settings and
     apply to **that file only**. an empty name skips the track.
  3. **Transcribe This File** sends just that file on.

  **Play** (⌘↩) sends every waiting file on: files you reviewed use your
  names, the rest use Settings. a reviewed file with no names is held back and
  named in a message, never transcribed as nobody. "Transcribe immediately"
  restores drop-and-go.
- **each transcript is saved next to its recording**: `session.mkv` →
  `session.md`, then `session 2.md`. existing files are never overwritten.
- **one recording at a time**, since recognition competes for one GPU. a failed
  file is reported and the queue moves on; the ↻ button runs it again.
- **the list matches the disk**: saved rows whose transcript you deleted leave
  the list when the window is focused again. removing a row, or Clear Finished,
  only edits the list.
- **cancelling**: a waiting file has a cancel button, and Delete when its row
  is focused. **Cancel All** removes everything waiting and stops the running
  file; it asks first only when a file is running, because that is the only
  case that loses work. a cancelled file writes no transcript and is not a
  failure.
- **quitting the app stops nothing.** the queue, the names you typed and the
  file being transcribed belong to the server. open the app again, or a
  browser, and they are where you left them.

the Dock icon is a DJI Mic 2–style transmitter. while a file is processing it
animates and the badge shows the real queue position (`2/4`); there is no
percentage, because whisper doesn't report one. when the queue finishes the LED
turns green, or amber with `!` if anything failed. files waiting for you show
as a plain count. with Reduce Motion the icon holds a still frame.

## the server

- **lifetime**: nobody owns it. the app, `transcriber start`, `run`, `open`,
  `mcp` and any `transcriber <op>` start it if it is not running, and use it if
  it is. it exits by itself after 10 minutes with no window open and nothing
  queued or running (`TRANSCRIBER_IDLE_EXIT_SECONDS`, 0 = never). files waiting
  for review do not keep it alive: they are on disk. nothing is installed to
  start at login. `transcriber stop` stops it (refused while a file runs unless
  `--force`); `transcriber status` shows what it is doing without starting it.
- **small when idle**: the server never loads a model. each split or
  transcription runs in a `transcriber work` process, in its own process group,
  that exits when the job ends and takes ffmpeg and whisper with it. cancel
  signals the whole group and repeats until the job has settled, because one
  signal can land between two tools. if the server is killed, its worker
  notices the closed pipe and stops too.
- **durable**: the queue, split tracks and typed names are written to
  `state.json` before a command is answered. after a crash or restart, files
  waiting for review are as you left them (listening copies included), approved
  files continue by themselves, and the file that was being transcribed is
  marked failed ("interrupted"), never saved; retry runs it again. it is not
  rerun automatically: a file that crashes the server would loop, and a
  transcript written in the last instant would be written twice.
- **local only**: bound to 127.0.0.1; a new token per launch (`server.json`,
  mode 600) carried in the page address's fragment and removed from it at once;
  exact Host and Origin checks; no CORS; JSON bodies up to 1 MiB. recordings
  must be inside `allowedRoots` (Settings → Folders; default: your home folder
  and `/Volumes`; on linux `/media`, `/mnt` and `/run/media`), judged after resolving symlinks. saving settings can widen
  those folders and choose tool directories, so the token is worth what your
  user account is worth. after a restart an open browser tab says it is no
  longer connected; open it again from the app or `transcriber open`.
- **a browser cannot give a page a dropped file's path**, and transcripts are
  written beside the recording, so in a browser you choose recordings from a
  list of the server's allowed folders. nothing is uploaded. the app has no
  such limit: it sees real paths.

files live in `~/Library/Application Support/Transcriber/` on macOS and
`/transcriber` (default `~/.local/state/transcriber`) on linux (`TRANSCRIBER_HOME`):
`config.json`, `state.json`, `previews/`, `server.json`, `server.log`.

## operations

every capability is declared once in `core/contract.ts` (input schema, result,
failure kinds, effect) and implemented once in `core/operations.ts`. every
interface is a projection of that list; none has its own implementation.

```sh
transcriber ops                              # the catalog, with input schemas
transcriber queue.add ~/rec/session.mkv      # generated: positionals fill the operation's main input
transcriber call queue.setNames '{"itemId":"…","names":[{"track":1,"name":"Watts"}]}'
curl -X POST http://127.0.0.1:$PORT/api/op/queue.list -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}'
```

`queue.list · add · advance · setNames · play · cancel · cancelAll · retry ·
remove · clearFinished · refresh`, `config.get · save`, `setup.check`,
`paths.list`, `server.status · stop`.

failures keep their kind on every interface, and a resolved failure is never a
success:

| kind | HTTP | CLI exit | MCP |
|---|---|---|---|
| invalid-input | 400 | 2 | `isError` |
| denied | 403 | 1 | `isError` |
| not-found | 404 | 1 | `isError` |
| conflict | 409 | 1 | `isError` |
| unavailable | 503 | 1 | `isError` |
| unexpected exception | 500 | 70 | `isError`, no failure kind |

state arrives on `GET /api/events` (server-sent events): a snapshot first, then
`item`, `removed`, `config`, `idle` and `notice`, each with the revision it
produced. a reconnect gets a fresh snapshot.

**agents**: `transcriber mcp` speaks MCP over stdio, in both the current
revision (2026-07-28: per-request metadata, `server/discover`) and the
handshake revisions (2025-11-25 and earlier). an agent can add, split, name,
play, cancel, retry, read and save settings, check setup and list allowed
folders. it cannot read transcripts through the server (it gets their paths),
upload, delete files, reach outside the allowed folders, or stop the server.
`queue_cancel` and `queue_cancelAll` discard work; `config_save` is privileged.

`transcriber serve` is the same operations as NDJSON over stdio
(`{ "id", "op", "input" }`). it lives as long as its stdin and keeps nothing.

## configuration

`config.json` is validated on every save and read again before each file, so
changes apply to the next file in the queue. a malformed file shows an error
and is never silently reset.

```json
{ "version": 1, "mode": "split", "onDrop": "review",
  "speakers": [{ "track": 1, "name": "ana" }, { "track": 2, "name": "bruno" }],
  "language": "pt", "vocabulary": [],
  "model": "~/.cache/whisper.cpp/ggml-large-v3-turbo.bin (absolute path)",
  "speechDetector": "~/.cache/whisper.cpp/ggml-silero-v6.2.0.bin (absolute path)",
  "toolDirectories": ["/opt/homebrew/bin", "..."],
  "allowedRoots": ["/Users/you", "/Volumes"] }
```

`track` is a zero-based audio-track index (OBS: 0 = mixed, 1 = mic, 2 =
desktop), not an ffprobe stream id. `"mode": "single"` transcribes the default
audio track, with an optional speaker label.

**requirements**: `ffmpeg`, `ffprobe`, `whisper-cli`,
`whisper-vad-speech-segments` and the two model files. none are bundled; the
whisper model alone is about 1.6 GB. apps opened from Finder get a minimal
`PATH`, so `toolDirectories` is searched too. Settings → Setup and
`transcriber check` show what is missing.

## layout of the code

```text
core/                the engine (TypeScript, run directly by node from this tree)
  contract.ts          every operation and data shape; browser-safe, imports only arktype
  operations.ts        the handlers, and `invoke`: the one validated way in
  queue.ts             the queue's states and rules      store.ts     the queue on disk; what a restart may assume
  server.ts http.ts    the server, its lock, token and idle exit; HTTP and the event stream
  supervisor.ts work.ts  one worker process per job      roots.ts     allowed folders
  mcp.ts client.ts lifecycle.ts cli.ts                   transcribe.ts split.ts config.ts preflight.ts
web/                 the interface (React, built by Vite into web/dist, served by the server)
  src/components/      Toolbar, Queue (rows and the review panel), Settings, PathPicker
  src/drafts.ts        typed names and settings edits: what the server has not confirmed yet
  src/client.ts        operations over POST, state over the event stream
native/              the Mac app (Swift): a web view and what only an app can do
  App.swift            window, menu, drops on the icon, notifications
  WebShell.swift       the web view, file drops with real paths, messages from the page
  ServerClient.swift   finds or starts the server; never stops it
  QueueModel.swift     Dock icon and notifications, decided from the event stream
  DockAnimator.swift   SelfTest.swift (only with TRANSCRIBER_SHELL_TEST)
icon/icon.ts         SVG generator for the .icns and all Dock frames
```

**components take an id or the data.** `<Queue source="server" />` follows the
server; `<Queue items={…} />` renders exactly those and makes no request (an
empty list is a list). the same holds for `QueueRow`/`ReviewPanel` (`itemId` or
`item`), `Toolbar` (`counts`), `Settings` (`config`, `checks`) and `PathPicker`
(`listing`). both forms share one view that renders its inputs and knows no
route, window or server. a save that resolves to a failure keeps what was typed
and shows why; nothing closes or clears on failure.

**layout is CSS.** flex, wrapping, `min-width: 0` and container queries decide
what gives way as the box narrows: secondary buttons lose their labels, the
summary moves under the buttons, the secondary buttons move into "More"; Add
and Play never leave. components adapt to the box they are in, not the window.
no script measures anything.

**the look.** the app's window keeps its real title bar and the system's
window material behind a transparent page. the toolbar and buttons are the
page's own, translucent with `backdrop-filter`: an approximation of Liquid
Glass, not the system's. the native toolbar, and the solver and audit that laid
it out, are gone with the SwiftUI views; that was the price of one interface in
the app and the browser.

## build and test

```sh
pnpm install                                  # once, in the package root
pnpm run build:web                            # web/dist, which the server serves from this tree
node scripts/build-native.ts [--dmg] [--out <dir>]  # engine launcher + icons + app → build/Transcriber.app
node scripts/dev.ts                           # server (scratch data) + Vite with hot reload; prints the address
pnpm exec vitest run                          # engine, server, every interface (from the package root)
pnpm run test:web                             # the page, in WebKit, against a real server
node native/tests/shell.e2e.ts build/Transcriber.app                   # the built app, checking itself
swiftc -parse-as-library native/QueueModel.swift native/tests/QueueModelTests.swift -o build/tests/QueueModelTests && build/tests/QueueModelTests
pnpm run typecheck
```

no test uses a real recording or loads a model. recordings are tones made by
ffmpeg; `whisper-cli` and `whisper-vad-speech-segments` are replaced by
stand-in scripts, so the real pipeline (ffmpeg, worker process, process groups)
runs around them.

- **core**: the same scenario called directly, over stdio, over HTTP and as MCP
  tools, with the same outcome; invalid input; failures that must not read as
  success; a server killed mid-queue; cancellation between two tools; idleness
  after work (no worker, no child, no CPU, then exit); path escapes; the HTTP
  checks; eight simultaneous clients; start/stop/version replacement; the MCP
  protocol in both eras; and that `contract.ts` imports nothing from node.
- **web**: every behaviour above, driven in WebKit against a real server; typed
  names surviving a refetch, another window, a server restart and a refused save;
  components rendered from supplied data with zero requests; keyboard and
  accessible names; and a layout sweep (10 states × 60 window sizes from
  300×200 to 1200×800, plus widening) that fails on anything cut off,
  overlapping, wrapped or missing, with a test that the sweep can fail.
  `TRANSCRIBER_SHOTS=<dir>` also writes screenshots.
- **app**: `shell.e2e.ts` launches the built app with a private data folder.
  the app (without taking focus or showing a Dock icon) loads the page from the
  server it started, takes a file "dropped" on the window and one on the Dock
  icon by their real paths, opens Settings from the menu, plays, and records
  what it would have shown on the Dock and as notifications. the test then
  checks that quitting left the server running and idle, that reopening reuses
  it, and that an open app restarts a killed server.

## limits

- **signing**: ad-hoc, for this machine only. a copied dmg is quarantined;
  sharing would need a Developer ID and notarization.
- **platform**: Apple Silicon, macOS 26 or later.
- **one machine, one user**: no phone, no sync, no uploads, no accounts.
- **file types**: the app accepts audiovisual/audio/movie types (mkv/mka via
  IINA's types) without becoming their default opener.
- **notifications**: the app asks for permission on first launch. a browser tab
  shows no notifications.
- **more than about six tabs** in one browser will stall: each holds one event
  stream and browsers limit connections per site.
