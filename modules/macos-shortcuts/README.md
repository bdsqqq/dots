# macos-shortcuts

the global shortcuts from System Settings → Keyboard → Shortcuts → App Shortcuts → *All
Applications* (`NSUserKeyEquivalents` in `NSGlobalDomain`), kept in step with
[`app-shortcuts.json`](app-shortcuts.json) in both directions.

they cannot be a symlink: the value is one key inside `.GlobalPreferences.plist`, which
`cfprefsd` owns and rewrites by rename. so the tracked file is a copy, and `cli.ts sync`
is what keeps it honest.

## using it

- **change a shortcut in System Settings**: a banner says `saved N shortcut changes to
  app-shortcuts.json`. commit the file when you like.
- **edit `app-shortcuts.json` by hand**: within a second the system has it, and a banner says
  `applied N shortcut changes`. running apps pick it up when they relaunch.
- **a new machine**: `darwin-rebuild switch` seeds the system from the file.
- `node cli.ts status --file app-shortcuts.json` shows what `sync` would do and writes nothing.

values are menu item titles and key strings: `@` ⌘, `$` ⇧, `~` ⌥, `^` ⌃, so `"Go to
Folder…": "@o"` is ⌘O.

## how it decides

`~/.local/state/macos-shortcuts/NSGlobalDomain.json` is the *baseline*: the last state both
sides agreed on. it is per machine and never tracked. for each title, `sync` compares live,
file and baseline:

| live | file | meaning | result |
|---|---|---|---|
| = baseline | differs | hand edit | file → live |
| differs | = baseline | UI edit | live → file |
| differs | differs (not equal) | both edited the same title | **live wins**, reported as `degraded` |
| absent | = baseline | deleted in the UI | removed from the file |
| = baseline | absent | deleted by hand | removed from the system |

a title missing on one side and present in the baseline is a deletion there, and it propagates.
that is what makes deletes work both ways.

safety rules, each covered by a test:

- an **invalid file** (bad json, non-string key, empty title) fails the whole run before anything
  is written, to either side or to the baseline. the next valid edit recovers.
- a **missing or unreadable baseline** infers no deletions: both sides are unioned, live wins
  disagreements. a first run can add things, never destroy them.
- the system write replaces only `NSUserKeyEquivalents`; other keys in the domain are untouched.
  it is written as an xml plist, because `defaults write -dict` rejects values such as `@[`.
- live is written first, then the file, then the baseline. a failure part-way leaves a state the next
  run re-plans from and converges.
- the **tracked file must exist**. a missing file, `null`, or anything that is not a map of strings is an
  error that changes nothing; `{}` is how you clear every shortcut on purpose. every read of it, including the
  recheck before a write, goes through the same rule.
- **one sync at a time**: a kernel lock (`lockf` taking an flock on a descriptor `cli.ts` holds open) covers the
  read, the write and the baseline. there is no helper process, pid file or stale-lock cleanup: the kernel
  drops the lock when the descriptor closes or the process dies, even by `kill -9`. a second run waits up to
  10 seconds, then reports `busy` (a lock that cannot be taken at all is `lock_failed`). if either side changes
  between the read and the recheck just before the write (a UI edit, an editor save), the plan is made again
  instead of overwritten. a change landing after that recheck, during the write itself, is not caught: the
  window is milliseconds, and the next run sees the difference.
- titles such as `__proto__` and `constructor` are ordinary data, and lone surrogates are rejected, because argv
  and xml would silently turn them into a different title.
- `sync` writes nothing when nothing changed, so its own write retriggers the watcher once and that
  run is a no-op.

## triggers

[`default.nix`](default.nix) adds a launchd agent that runs `sync` when either side changes
(`WatchPaths` on the plist and on the file; the plist watch survives `cfprefsd`'s rename), at
load, and `home.activation` runs it on every switch. it runs the working-tree `cli.ts`, so edits
take effect without a rebuild.

## events

one `service-events` event per run, `shortcuts.sync` or `shortcuts.status`, with `trigger`
(`watchpaths`, `activation`, `manual`), `reasonCode` (`unchanged`, `synced`, `conflict_resolved`, or a failure
code such as `invalid_file`), `readiness` (baseline: `present`, `missing`, `unreadable`) and
`toFileCount`, `toLiveCount`, `conflictCount`. filter on `outcome` to skip the settle runs:
`skipped` is noise, `succeeded` is a real change, `degraded` is a conflict, `failed` needs you.
the log is `~/Library/Logs/macos-shortcuts.log`.

## not covered

- `com.apple.symbolichotkeys` (Spotlight, Mission Control and the like) has numeric ids and another
  shape; it needs its own pass.
- a crash between the live write and the baseline write can lose a UI edit made inside that gap, if a second
  failure follows. a journal would close it; the cost was judged larger than the risk.
- per-app shortcuts (`com.apple.Safari` and so on) use the same key in another domain. `--domain`
  and `--baseline` already take it; no agent watches it yet.
