# developing the shell on htz-lab

htz-lab runs the shell headless, from [headless-desktop](../../headless-desktop/default.nix):
a weston headless output (1920x1200), niri nested in it at scale 1.5 (1280x800
logical, like lgo-z2e), quickshell from `~/.config/quickshell`, which links to
this checkout. everything renders on the CPU (mesa llvmpipe).

## edit loop

htz-lab has no syncthing; its checkout is a git clone that the hourly upgrade
fast-forwards. for uncommitted edits, push the directory from the mac:

```sh
rsync -a --delete ~/commonplace/01_files/nix/modules/quickshell/ \
  htz-lab:commonplace/01_files/nix/modules/quickshell/
```

quickshell reloads QML on change. this overwrites htz-lab's copy; commit there first if it has edits.

## on htz-lab (`ssh htz-lab`)

```sh
export XDG_RUNTIME_DIR=/run/user/1000
eval "$(systemctl --user show-environment | grep -E '^(WAYLAND_DISPLAY|NIRI_SOCKET)=' | sed 's/^/export /')"
qs ipc call launcher open        # also: volume showOsd, control-center open, bar toggle
grim /tmp/shot.png               # whole output, 1920x1200, minus live glass (below)
systemctl --user restart quickshell          # full restart
journalctl --user -u quickshell -f           # qml warnings
systemctl --user restart niri-headless       # restarts niri and quickshell
```

high-contrast content behind a surface: `swaybg -c '#ff00ff' &` fills the
background; `swaybg -i <png> -m fill &` puts any image there. kill it by PID.

copy a screenshot to the mac: `scp htz-lab:/tmp/shot.png .`

no pipewire, so the volume OSD shows without a sink.

## screenshots of live glass

on lgo-z2e grim and niri's own screenshots show the glass, once niri was started
with ../../niri/lgo-z2e.kdl. with only the hide rule
of ../../niri/home.nix, as on htz-lab and in a scratch niri, niri drops the glass
layers from every screen capture, those included, so a capture taken
inside the niri that runs the shell shows the desktop without bar, launcher,
OSD or notifications. photograph that niri from outside: on htz-lab, `grim`
against weston (`WAYLAND_DISPLAY=wayland-headless`,
[hostSocket](../../headless-desktop/default.nix:15)); for niri nested as a winit window, the parent niri's window
screenshot:

```sh
id=$(niri msg --json windows | jq '.[] | select(.title == "niri") | .id')
niri msg action screenshot-window --id "$id" --path /tmp/shot.png
```

## checking a live activation on lgo-z2e

over ssh, target the service pid rather than relying on the ssh session's
config search path. `active` alone doesn't mean the latest qml loaded. check
for `Configuration Loaded` after the edit and the expected ipc targets:

```sh
pid=$(systemctl --user show -P MainPID quickshell.service)
journalctl --user -b _PID="$pid" -n 50
qs ipc --pid "$pid" show
readlink /proc/$(systemctl --user show -P MainPID niri.service)/exe
readlink -f /run/current-system/sw/bin/niri
```

a shell reload doesn't replace niri. compare the running and installed store
paths above before testing compositor changes. if the session still runs the
old build, recheck after a fresh login.

the shell reports what it did as JSON lines under the identifier `quickshell`
([ShellEvents.qml](../ShellEvents.qml), [events.ts](../primitives/events.ts)):

```sh
journalctl --user -t quickshell -o cat -n 20 | jq -c '[.operation, .outcome, .durationMs, .context]'
```

`sourceHash` says which code ran: every qml, js, shader and script but tests and
docs. `sourceAvailable: false` means some changed while it loaded
(`unverifiedHash`), so it may run a mix, or that it couldn't be read: touch
`shell.qml` once the copy is done. the settings the shell writes itself
(`controlcenter/{layout,displays,ambient}.json`) are left out on purpose, since
they change without a load; `configHash` is of those, as of the load.

`outcome: unknown` with `reasonCode: dispatched` is a launch or a command that
never says how it went. `error` is the driver's or the command's own text.

for missed gestures, note the time of each attempt. `edge.pull` events are recognized
pulls and fallbacks, not every touch. `durationMs` measures shell handling time, not
finger speed: batched events can have distinct input timestamps. test the first
launcher pull separately; it uses the cached app list rather than rebuilding mid-drag.
over a fullscreen window the touches come from niri: `trigger: stream`. one that niri
kept to itself is `skipped` with its reason, such as `session`, `dialog` or
`second_finger`, once a minute until a touch comes through again.

## nested niri on lgo-z2e

a scratch niri as a winit window inside the running session, with a scratch
shell in it; never the live shell. build the branch's niri as the normal user
(`nix build .#nixosConfigurations.lgo-z2e.config.programs.niri.package`),
then `niri -c <test.kdl>` and point quickshell at its socket
(`niri.wayland-N.<pid>.sock` in `$XDG_RUNTIME_DIR`: set `WAYLAND_DISPLAY` and
`NIRI_SOCKET`). `qs ipc -p <checkout> call bar toggle` reaches the scratch
shell (`show` collides with `qs ipc show`). kill each process by its pid.
the glass logs its mode once at startup: `glass: live backdrop (...)` or
`glass: frozen backdrop (<why>)` (../design/Compositor.qml).
