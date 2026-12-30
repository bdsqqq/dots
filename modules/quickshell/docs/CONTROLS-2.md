# ten more controls

**proposal.** add now playing, mic mute, do not disturb, auto-rotate, auto-brightness, night shift, keep awake, screen record, Tailscale and Syncthing as [verticals](./CONTROLS.md#the-vertical-owns-behavior). land placement-by-data first (slice 0), so that every later slice replaces only its own files and shows up on the device the moment it merges. three things need the user before their slices start: a system activation for the sensor daemon and the Tailscale operator, whether keep awake is worth building while nothing on the device idles, and what auto-rotate does while a game is open ([decisions](#decisions-for-the-user)).

probes ran read-only on lgo-z2e on 2026-12-22; "probed" below means one of those, with the command in [what the device says](#what-the-device-says). everything marked I THINK(?) is unverified and is the owning slice's first check.

## what the device says

| question | probe | result |
| --- | --- | --- |
| niri and gamma / idle protocols | `strings $(readlink -f $(command -v niri))` on `niri 26.04 (1c42182)` | the binary carries `zwlr_gamma_control_manager_v1`, `zwp_idle_inhibit_manager_v1`, `ext_idle_notifier_v1`. strings, not an advertised global: `wayland-info` isn't installed. so wlsunset / gammastep / wl-gammarelay I THINK(?) work |
| sensors | `cat /sys/bus/iio/devices/iio:device*/name` | `als` (device0), `gyro_3d`, `accel_3d` (device2), 12.5 Hz. `/dev/iio:device0` is `crw------- root`; raw sysfs values are world-readable |
| sensor daemon | `monitor-sensor`, 2026-12-23, after the activation | iio-sensor-proxy 3.9 runs. a user service may claim (`systemd-run --user`), plain ssh is refused |
| sensor values | the same | orientation `undefined`, then `normal`; tilt `vertical`; light 7.7 to 14.2 lux, about one line a second. the ~0.9 m/s² at rest read before is out of scale, but [orientation goes by the ratio of the axes](https://gitlab.freedesktop.org/hadess/iio-sensor-proxy/-/raw/3.8/src/orientation.c). whether each edge has the right name: [to check by hand](#auto-rotate-and-the-displays-queue) |
| who else reads the IMU | `systemctl list-units` | `inputplumber.service` runs. whether it holds the accel buffer: not probed |
| idle policy | `pgrep swayidle\|hypridle`, `/etc/systemd/logind.conf` | no idle daemon; logind has only `HandlePowerKey=ignore`. nothing dims, blanks or suspends on idle today |
| Tailscale | `tailscale debug prefs`, `ls -l /var/run/tailscale/tailscaled.sock`, `curl --unix-socket … /localapi/v0/{status,prefs,watch-ipn-bus}` | `OperatorUser: null`, `WantRunning: true`, `BackendState: Running`. socket is `srw-rw-rw-`; status, prefs and the ipn bus stream answer the plain user. writes need the operator |
| Syncthing | `systemctl show syncthing`, `ls -l ~/.config/syncthing/config.xml`, `curl 127.0.0.1:8384/rest/noauth/health` | system unit as `bdsqqq`, 2.1.7, [config dir and GUI address](../../syncthing/default.nix:76). `config.xml` is `-rw------- bdsqqq`, one `<apikey>`. health 200 without a key, `/rest/events` 403 without one |
| media | `busctl --user list \| grep mpris`, qmltypes under the running `quickshell-wrapped` | only activatable `playerctld` (inactive). Quickshell 0.3.2 ships `Services/Mpris` and `Wayland/_IdleInhibitor` |
| mic | `wpctl inspect @DEFAULT_AUDIO_SOURCE@` | node 56, "Digital Microphone", volume 1.30 |
| backlight | `ls -l /sys/class/backlight/amdgpu_bl1/brightness` | `-rw-rw-rw-`, max 472000 |
| recorder | `command -v wf-recorder wl-screenrec` | `wf-recorder` in the user profile, not in the [shell's wrapper](../package.nix:42) |

## contracts

each row is one vertical: one definition, one provider, the same checked op from a tap, `qs ipc call controls invoke <id> <op>` and the launcher. every toggle requests an absolute state. `accepted` is confirmed by the readback column, never assumed.

| id · title | backend | events (no polling) | ops | applied when | privileges | fails as |
| --- | --- | --- | --- | --- | --- | --- |
| `media` · Now Playing | `Quickshell.Services.Mpris`; I THINK(?) `Mpris.players`, `isPlaying`, `canGoNext`, `trackTitle`, `trackArtUrl` | the service's dbus `PropertiesChanged`. position is read once on open and on seek, never ticked | `setPlaying(bool)`, `next`, `previous`, `selectPlayer(id)` | the player's playback state or track changes | none | no player: `unavailable("Not playing")`, the slot stays. `canPause` false: the op is `denied`. a player that never answers: `timeout` |
| `mic` · Default microphone | quickshell's own handle on the node, `audio.muted`: an id given to `wpctl set-mute` can be [another microphone by then](../verticals/MicProvider.qml:7) | `Pipewire.defaultAudioSource` + a `PwObjectTracker` on it: `ready`, `audio.muted` | `setMuted({ id, muted })` (a bare bool over IPC: the default when it arrives), `selectInput(id)` | a `wpctl get-volume` begun after the write, with no change since ([`Ear`](../verticals/mic.ts:50)), agrees | none (`audio` group, already held) | no source, or one that can't be read: `unavailable`. another default before the press: `stale`; mid-request: `disappeared` |
| `dnd` · Do Not Disturb | shell state, gating popups in [NotificationPopups](../NotificationPopups.qml) | the property itself | `setEnabled(bool)` | synchronously | none | can't |
| `rotate` · Auto-Rotate | one [`monitor-sensor`](../verticals/sensors.ts) shared with auto-brightness, running only while either is on and claiming only what is on; the way it is held becomes an `auto` job on the [displays queue](../verticals/displays.ts) | the process's stdout, one line per change; a way counts after [700 ms upright](../verticals/rotate.ts) | `setEnabled(bool)` | on: the sensor's own first line. each turn: the displays readback shows the transform | `hardware.sensor.iio.enable` | no sensor or daemon at start: `unavailable`. it goes while on: 6 s to come back, then off with the reason, not saved. a turn that doesn't take: stays on, the row says so |
| `display` (existing) + auto | the same `monitor-sensor` → lux → [goal](../verticals/ambient.ts) → the [one brightness writer](../verticals/DisplayProvider.qml) | stdout lux lines; the backlight `FileView` the provider already has | adds `setAuto(bool)` | process running and one lux read | same as rotate | no light sensor: the switch is absent, the slider works as today. a write that fails or changes nothing: off, with the reason |
| `night` · Night Shift | `wl-gammarelay-rs` started only while on; I THINK(?) `busctl --user set-property rs.wl-gammarelay / rs.wl.gammarelay Temperature q <K>` | its dbus `PropertiesChanged`; process exit | `setEnabled(bool)`, `setWarmth(percent)` | property reads back the kelvin asked for | none | compositor refuses gamma, or another client holds it: process exits → `driver` |
| `awake` · Keep Awake | one helper, [`quickshell-awake`](../verticals/awake-hold.c), holding logind's `idle` lock and niri's `org.freedesktop.ScreenSaver` cookie (feeds the same idle state as a wayland inhibitor, needs no surface). never `sleep`: a suspend someone asks for (launcher, power key) still works | the helper's `held <deadline>` line, only while both are held | `setEnabled(bool)`, `setFor(minutes)`, 0 for no limit | the helper confirms this request's deadline | the wrapper carrying the helper | either lock refused or lost: the helper exits, which drops the other: off, `driver` |
| `record` · Record | `cleanshot-niri record-output <name>` / `record-stop`, new subcommands beside [`record`](../../niri/home.nix:187) | `FileView` on `~/.local/state/cleanshot-niri/recording.pid`; one `kill -0` per change | `setRecording(bool)` | pid file appears with a live pid; on stop it is gone and the mp4 is nonempty | none | encoder dies: file cleared, `driver`. a recording started from Super+Shift+5 reads as on |
| `tailscale` · Tailscale | the pref edits behind `tailscale up`, `down` and `set --exit-node`, as `PATCH …/localapi/v0/prefs` on the socket: the CLI's `up` [starts a login when there is none](../verticals/tailscale.ts:8) | one held `curl -N --unix-socket /var/run/tailscale/tailscaled.sock …/localapi/v0/watch-ipn-bus` while a consumer [holds](../verticals/Registry.qml:343) or a request waits; a line only says when to read status and prefs again. its engine line comes every 2 s, so a connection that is silent or talks nonsense is replaced, at most every 5 s | `setConnected(bool)`, `setExitNode(row id, "" for none)`. automatic choice is shown ("auto via lamp", its own row) and any other choice ends it; nothing here turns it on | a good read begun after the change shows it, also when the change's own answer was lost | `--operator=bdsqqq`; reading needs none | no operator: `denied`. `NeedsLogin`: "Sign-in needed", nothing to switch, no login flow in the shell. gone or hung: "Not running" / "Not answering" |
| `syncthing` · Syncthing | REST on 127.0.0.1 at the port `config.xml` names: `POST /rest/system/pause` and `/resume` (all devices), `/rest/db/scan` per folder that isn't paused | a chain of 4 s long polls of `GET /rest/events` while held, each asking for `system/status` first, whose `startTime` tells a restart; any event only says when to read folders, connections and each folder's `db/status` again. at rest nothing runs and nothing claims to know: `controls read` has `live: false` and when it last looked | `setPaused(bool)`, `rescan` | pause: a good read begun after the change shows every device's `paused` (some of them is neither: "1 of 2 paused", resume all). scan: every folder answered; after 60 s it says "still looking" while a folder is seen to be, and the scan goes on | read `config.xml` (already ours), again before every request; the key goes only to a GUI that is clearly on, on this device and plain http | "Not running", "Not answering", "No access" (no key, or a wrong one). no start/stop: the unit is the system's |

### what each one must get right

- **media.** pick the playing player, else the one that changed last; drop the `playerctld` proxy so a player isn't listed twice. the slot never disappears (a tile that comes and goes reflows the grid). art loads only while the card or detail is visible. `controls read media` returns title and artist; that is local IPC, not a log line.
- **mic.** a vertical of its own rather than a row in `sound`, so the slice doesn't touch `sound.ts`. same request shape as sound: node id + generation, so a recycled id is `stale`.
- **dnd.** popups are suppressed; everything still lands in the [center and history](../NotificationCenter.qml). critical urgency passes (the displays [failsafe](../verticals/DisplaysProvider.qml) notifies that way). on survives a shell restart. the bar shows `moon.fill` while on.
- **rotate.** see [interactions](#auto-rotate-and-the-displays-queue).
- **auto-brightness.** see [interactions](#auto-brightness-and-the-slider).
- **night.** one fixed warmth, no schedule in v1 (a schedule is one single-shot timer to the next boundary, later). gamma is applied at the output, so screenshots and recordings stay neutral. off = stop the process; the compositor restores the ramp.
- **awake.** no timer unless `setFor` asked for one: a single wall-clock deadline in the helper, because the tile says "until 15:04". a suspend or a clock change past it ends it at once. resets to off on shell restart, by intent. see the [decision](#decisions-for-the-user): nothing on the device idles today.
- **record.** recordings and screenshots show the shell's panels, notifications included: on lgo-z2e the [hide rule](../../niri/default.nix) covers only the shell's own captures. until niri was started with that rule they show none of them; the card says which it is ([Compositor.qml](../design/Compositor.qml) `panelsRecorded`). records the focused output, no `slurp` step. the summary is the start time ("since 14:02"), not a ticking counter.
- **tailscale.** `down` drops ssh-over-tailnet and Syncthing's [relay addresses](../../../hosts/lgo-z2e/default.nix:188): it asks first, like [turning a display off](./CONTROLS.md#displays). `up` never asks.
- **syncthing.** the key is read by a `FileView` and goes to `curl -K -` on stdin, with the urls: never in an argv, a log or `controls read`. not QML's `XMLHttpRequest`: in Qt 6.12 each aborted request keeps one of the host's six connections, so a few closed cards end all requests. pause is stored in Syncthing's config and survives a reboot, so the paused face must be unmistakable, and pausing asks first, like turning tailscale off.

## layout

**`layout.json` places everything (slice 0).** [`layoutPanel`](../controlcenter/grid.ts:240) turns [`layout.json`](../controlcenter/layout.json) and the registry's ids into tiles, through [`packSlots`](../controlcenter/grid.ts:95):

- every slot's rect comes from the packer. the five existing tiles keep their own QML, placed at the rect of the slot that names them (`links`, `output`, `power`, `screen`, `volume`, each at its default size and target; changed, it's an ordinary slot). any other slot draws through one generic [`Slot.qml`](../controlcenter/Slot.qml) (disc, pill, card) from one view model, [`slotModel`](../verticals/registry.ts), alone. a 2×2 other than `links` has no drawing yet and is dropped. moving the old five onto `Slot.qml` is the rest of E1b and not this track's.
- a slot whose vertical isn't in the registry is dropped **before** packing; same for a group member. `layout.json` therefore ships complete in slice 0 and each vertical appears when its slice merges, without an edit to `layout.json` or `ControlCenter.qml`. this is also what makes today's `tailscale` and `syncthing` group members harmless.
- 14 shapes is past [five per draw](../controlcenter/grid.ts:152): `batchShapes` splits by band, as E1a tested.
- expansion is unchanged: the slot keeps its rect, the card lifts to the level-3 layer ([`expandRect`](../controlcenter/grid.ts:298)).

the default, four columns, no holes ([`layout.json`](../controlcenter/layout.json), one file to reorder). tailscale and syncthing say their state without opening anything; the output, the microphone and night shift live in the sound and display cards ([`with`](./CONTROLS.md#place-it)):

```
links 2x2 (wifi bluetooth | more: network)   tailscale 2x1
                                             syncthing 2x1
screen 4x1   brightness slider; its card: displays, auto-brightness, night shift
volume 4x1   slider, header switch = mute, the output in words, a mark while the mic is muted;
             its card: outputs, the default microphone and its inputs
media  4x1   title / artist, previous · play · next
battery 2x1                                  rotate 1x1   awake 1x1
focus  2x1 (dnd)                             record 2x1
```

| control | in the grid | tap | detail card (hold or chevron) |
| --- | --- | --- | --- |
| media | 4×1 card, no range | play/pause on the glyph; title unfolds the player list | players, transport, seek |
| rotate, awake | discs | toggle | rotate: status ("Paused: game open"). awake: 15 min / 1 h / until off |
| mic, night | no tile: in the `volume` and `screen` tiles' cards | the switch there | mic: inputs. night: warmth range |
| dnd, record | pills | toggle | dnd: nothing more in v1. record: last file, "Record sound" |
| auto-brightness | no tile: a row in the card the `screen` tile opens | toggle | the same row in the display detail |
| tailscale, syncthing | pills | off or paused: on again. on: the card, as off asks | tailscale: on/off (off asks), tailnet, exit node. syncthing: per-folder state, pause all (asks), look for changes now |

7 rows: 7 × 88 + 6 × 12 + 32 = 720 of the 768 logical px under the bar; displays add no row (they open from the [brightness tile](./CONTROLS.md#displays)), and the panel already scrolls.

## interactions

### auto-rotate and the displays queue

auto-rotate is a rule **on the displays ctl**, not a second writer. `rotate` decides which way the panel is to be; `ctlStep` keeps that and, once nothing else is queued, turns the difference into a `CtlJob` of kind `"auto"` with one `transform` step on the built-in. it runs through the same queue, freshness check and readback, and the [lisgd restart](../verticals/DisplaysProvider.qml:88) fires as it does for a manual turn.

- **no keep/revert prompt.** the prompt guards a change the user can't see the result of; turning the device back is the undo, and a prompt per turn would make the feature unusable. so `auto` behaves like `rule`: no `revertFor`, no pending file.
- **it never queues behind intent.** no turn while the built-in is off, a job runs, or a keep/revert prompt is open; only the latest way is kept, and it is looked at again when the queue drains. one that doesn't take is tried once, until the way changes or a drm or config event.
- **it never persists.** `remember` in [`displays.json`](../controlcenter/displays.json) records kept manual changes only.
- **a manual orientation pick turns auto-rotate off** (display page, launcher, IPC), also a pick of the way it is now, and both cards say so. a pick keeps its own keep prompt; undone, auto-rotate stays off.
- **a turn put off is only kept while the device is held that way**: lying flat, a tilt the sensor can't tell, a sensor that is gone, or the built-in going off drops it, before the displays queue does anything else. it comes once a way has settled again.
- **held while the screen is recorded**, from the press to the saved file, and while a game or a fullscreen window is focused: the [active window](../primitives/niri.ts) of the focused workspace is `gamescope`, `steam` or `steam_app_*`, or covers its output. niri says the same of a window maximized to the edges. on release the way it is held settles again, then it turns.
- **to check by turning the device**: the [one table](../verticals/rotate.ts) maps `normal / left-up / bottom-up / right-up` → `normal / 90 / 180 / 270`. it follows from the words (left edge up: turned clockwise, so the picture turns counter-clockwise, as niri counts); how the sensor is mounted decides whether the words are right. sideways upside down: swap `90` and `270`. upright upside down: swap `normal` and `180`.

### auto-brightness and the slider

`display` stays the only brightness writer. auto adds a source of `setBrightness` calls, tagged so the provider can tell them from the user's.

- curve: lux → percent through the points in tracked [`controlcenter/ambient.json`](../controlcenter/ambient.json) (hand-editable, watched while auto is on), floor at the existing 3%. the points are a first guess.
- **the slider rebases, it doesn't pause.** let go, `offset = chosen − curve(lux)`; auto continues as `curve(lux) + offset`, saved. a pick mid-way ends the ramp there. a backlight change the provider didn't make (keys, logind), seen by its `FileView`, rebases the same way, one point included. `curve(lux)` takes a second reading or one that held for 3 s: the sensor's first is often 0.
- it starts from the level there is, also after a restart and when the built-in comes back: the first light has to last like any other.
- light that moves the goal under 4 points does nothing. more has to stay on one side for 2 s (brighter) or 3 s (darker), then counts only as far as it always went; the way there is steps of 1 or 2 points, at least 100 ms apart, then no timer. it ends early where the light no longer asks for more, and at once when the sensor goes. each step is read back before the next: another level is somebody's choice, an unchanged one is written again, five times, then auto turns off and says so. nothing is written while the built-in is off.
- **the switch** is a labelled row in the displays card and the display detail; the tile's header only says "auto". a bare switch beside "display" would read as the display's own.
- auto off keeps the current level. the slider's `%` and readback behave as today either way.

### do not disturb and notifications

one gate where a notification would become a popup: `dnd.on && urgency < critical` → it goes to history only. no change to the center, grouping or expiry. the shell's own notices (recording saved, displays failsafe) go through the same gate.

- it decides what shows, never what closes: a muted notice keeps its expiry, actions and image, and its entry in the center works until it expires.
- turning it on takes the popups on screen away, critical ones aside. turning it off pops nothing it muted, also not after a shell reload or on an output added later.
- an update from the sender asks the gate again: one that becomes critical pops, one that stops being critical goes.
- until the saved switch has been read, an arrival is recorded but held; it pops only if the switch turns out to be off. critical never waits. held ones take their place in arrival order.

### state that survives a restart

toggles (`dnd`, auto-rotate, auto-brightness + bias, night) live in `$XDG_STATE_HOME/quickshell/controls.json`, written only by the registry ([how](#plugging-one-in)), untracked: a tracked file that changes on every tap is noise in the repo. tunables a person edits (`ambient.json`, night's kelvin) are tracked next to `layout.json`.

## plugging one in

replace `verticals/<id>.ts` and `verticals/<Id>Provider.qml`, keep both names, add `verticals/<id>.test.ts`, then run `verticals/build.ts` and `launcher/build.ts` and commit both bundles. nothing else changes: the id's place in the registry, `layout.json`, the provider's loader and the launcher are already wired. a definition without `built: false` is live everywhere at once.

what a [definition](../verticals/vertical.ts) may add beyond the first six verticals' shape:

- `symbol`: the glyph while loading or unavailable. `face.title`: replaces the title in a tile (a track).
- `actions(s)`: up to three glyph buttons. a card draws them instead of its switch and chevron, and its glyph toggles; a pill has room for the first only. the detail card's header draws them instead of its switch too, and none when none can be used.
- `toggle(s).confirm`: this change asks first. a tile's tap opens the detail card; give that a `toggle` row with the same `confirm`.
- `explain(op, reason, s)`: its own words for a refusal ("no operator…"). `commands`: launcher entries.
- `choices(s, list)`: live options for its own "choose" command, whose source is `{ provider: "vertical:<id>" }` (mic's inputs, media's players), or `"vertical:<id>:<list>"` for a second one (mic's mute rows). read only while that launcher step is open.

what its provider gets from [`registry`](../verticals/Registry.qml):

- `saved(id)` / `save(id, patch)`: what survives a restart, in the one shared `controls.json` ([store.ts](../verticals/store.ts)). wait for `savedReady` before acting on it. `save` merges into the vertical's own object. a `save` from inside a change handler is fine: bindings on `saved` hear of any save once the handlers are done. the file is program-owned state: read once at startup, never watched or reread, so an edit made while the shell runs is overwritten. writes are atomic, one at a time, and start at once; saves made meanwhile share the next one, and a reload or quit flushes what's left (SIGTERM doesn't: it loses a write still running, some 10 ms). a failed write is logged and retried by the next save. a file that doesn't parse (or whose entries aren't all objects) is logged and moved to `controls.json.broken`, and the shell starts from nothing. never open the file yourself.
- [`watchStep`](../verticals/watch.ts), for state that lives in a daemon with an event stream (tailscale, syncthing): when to listen, read, write and give up.
- `hold(key, on)`, if the provider defines it: a `card:…` key while a tile or the group's card shows the vertical, a plain key while its detail lists rows. a held stream (tailscale, syncthing) runs on either; a scan only on a plain one.

two traps. Logic.js is one scope: prefix private top-level names with the id. and Qt's engine rejects object spread, bare `catch`, `flat`, `flatMap`, `findLast` and `at`; one of them takes the whole shell down, so [slot.test.ts](../verticals/slot.test.ts) fails on them.

## launcher and symbols

each vertical file exports its own launcher commands; [`verticals/commands.ts`](../verticals/commands.ts) collects them from built verticals and [`launcher/commands.ts`](../launcher/commands.ts) spreads that list, so a slice edits neither (it reruns `launcher/build.ts`, which writes them into the bundle as data). every entry is a call, `{ vertical, op, input }`, that [`Runner.qml`](../launcher/Runner.qml) asks of the registry in-process, like the [displays entries](../launcher/commands.ts:82).

| vertical | entries |
| --- | --- |
| media | play or pause · next track · previous track |
| mic | mute microphone (on/off) · input device (choose) |
| dnd | do not disturb (on/off) |
| rotate | auto-rotate (on/off) |
| display | auto-brightness (on/off) |
| night | night shift (on/off) · warmth (percent) |
| awake | keep awake (on/off · 15 min · 1 h) |
| record | start recording · stop recording |
| tailscale | turn on · turn off (confirms) · exit node (choose) |
| syncthing | pause syncing (confirms) · resume syncing · look for file changes now |

**new SF Symbol names** (each present in macOS 27.3's `CoreGlyphs.bundle/…/name_availability.plist`; `mic.*` is now an alias of `microphone.*`, and [names.ts](../symbols/names.ts:5) takes current names only): `backward.fill`, `cup.and.saucer`, `cup.and.saucer.fill`, `exclamationmark.arrow.trianglehead.2.clockwise.rotate.90`, `forward.fill`, `lock.open.rotation`, `lock.rotation`, `microphone.fill`, `microphone.slash.fill`, `moon`, `music.note`, `network`, `network.slash`, `pause.circle.fill`, `pause.fill`, `play.fill`, `record.circle`, `stop.circle.fill`, `sun.horizon`, `sun.horizon.fill`.

on / off pairs: dnd `moon.fill` / `moon` · night `sun.horizon.fill` / `sun.horizon` · rotate `lock.open.rotation` / `lock.rotation` · mic `microphone.fill` / `microphone.slash.fill` · awake `cup.and.saucer.fill` / `cup.and.saucer` · record `stop.circle.fill` / `record.circle` · tailscale `network` / `network.slash` · syncthing [existing arrows](../symbols/names.ts:10) / `pause.circle.fill`, error `exclamationmark.arrow…`. media: `music.note` idle, transport glyphs. reused: `moon.fill`, `sun.max.fill`.

## nix changes

all in slice N, so the user activates once.

- [`package.nix`](../package.nix:42) `runtimeDeps`: `iio-sensor-proxy` (monitor-sensor), `wl-gammarelay-rs`, `tailscale`, `curl`, `wf-recorder`, and `cleanshot-niri`. `systemd-inhibit`, `busctl`, `wpctl` are already there through `systemd` and `wireplumber`.
- `cleanshot-niri` is a `let` binding inside [niri's home module](../../niri/home.nix:71): lift it to a package both modules consume, and add `record-output <name>` / `record-stop` (absolute state, no toggle, no `slurp`).
- `hosts/lgo-z2e/default.nix`: `hardware.sensor.iio.enable = true;` and `services.tailscale.extraSetFlags = [ "--operator=bdsqqq" ];` (the Tailscale module [keeps its own flag at normal priority](../../tailscale/default.nix:35) so a host flag merges; [its test](../../tailscale/default.test.nix:24) already covers this exact flag).
- checks: `nix eval` of `nixosConfigurations.lgo-z2e…toplevel.drvPath`, `nix build` of the wrapper and of the home activation package (the niri script changed). not activated by the slice.

## risks

- **the sensors may not behave.** they answer after the activation; the edges' names and the curve still need a person and the device.
- **gamma on niri 1c42182** is inferred from strings. `night`'s first check is one `wl-gammarelay-rs` run in a scratch nested niri ([DEV.md](./DEV.md#nested-niri-on-lgo-z2e)), not on the live display.
- **`IdleInhibitor` needs a mapped surface**, and the bar unmaps over fullscreen; niri honours an inhibitor only on a visible surface, so keep awake takes its `org.freedesktop.ScreenSaver` cookie instead.
- **recording cost.** software x264 at 1920×1200 beside a game will drop frames; I THINK(?) `wf-recorder -c h264_vaapi -d /dev/dri/renderD128` is the fix. measure before making record a default tile.
- **slice 0 is the only one that can break the panel.** it moves five working tiles onto packed rects. it merges alone, with before/after screenshots of every tile and expansion.
- **generated bundles** (`verticals/Logic.js`, `controlcenter/GridLogic.js`, `launcher/LauncherLogic.js`) are committed and will conflict on every merge. never hand-merge them: take either side, rerun the three `build.ts` (verticals before launcher), commit.
- **main is live on the handheld.** a half-built vertical must be absent from the registry, not present and broken; that is what the stub + filter in slice 0 is for.

## slices

every slice: its own worktree and branch off `main`, merge `origin/main` in (no rebase, no force) before hand-off. checks for all: `timeout 120 node --experimental-strip-types --test` on the touched test files; `timeout 120 node --experimental-strip-types <dir>/build.ts --check` for the three bundles; `qmllint` on changed QML; the coordinator's headless full-shell load of the branch on lgo-z2e (scratch shell from a `/tmp` checkout, its own PID, after `pgrep -f "[s]teamapps/common"` is empty; never the live shell) with no new QML warnings and `qs ipc -p <checkout> call controls read <id>` answering.

**merge order: 0 → N → A · B · C · F · G · H in any order → D → E → I → J.** 0 and N have no files in common and build in parallel. everything after 0 builds in parallel; the order only fixes who merges first where two slices share a file (D and E: none, but both wait on N's activation; I waits on the operator; J last because it is the least certain backend).

| slice | owns | done when |
| --- | --- | --- |
| **0 · placement + plug points** | `ControlCenter.qml`, `controlcenter/{Slot.qml,layout.json,layout.ts,grid.ts,*.test.ts}`, `verticals/{registry.ts,Registry.qml,vertical.ts,commands.ts}` (`vertical.ts` gains optional `actions(s)`: up to three glyph buttons a card or pill draws trailing, each a `Call`; media's transport), `launcher/commands.ts`, `symbols/names.ts`, and a stub `verticals/<id>.ts` + `<Id>Provider.qml` for each of the nine new ids (`built: false`, not in the registry's public map) | the panel looks and behaves as before from packed rects; an unknown-to-registry slot is dropped, tested; a fixture vertical placed as disc, pill and card renders and toggles through `Slot.qml` with supplied state and no I/O; all 20 names are in `names.ts`; a vertical's exported commands reach the launcher only when it is built |
| **N · nix prerequisites** | `package.nix`, `../niri/{home.nix,cleanshot-niri.nix}`, `../../hosts/lgo-z2e/default.nix` | eval + the two builds pass; `cleanshot-niri record-output` / `record-stop` exercised in a scratch niri; after the user activates: `monitor-sensor` output recorded in this doc, `tailscale debug prefs` shows the operator |
| **A · mic** | `verticals/{mic.ts,MicProvider.qml,mic.test.ts}` | mute from tile, IPC and launcher reach one op; readback confirms; no source is `unavailable`; a swapped default source is `stale` |
| **B · dnd** | `verticals/{dnd.ts,DndProvider.qml,dnd.test.ts}`, `NotificationPopups.qml`, `shell.qml`, `Bar.qml` | on: `notify-send` shows no popup and lands in the center; `-u critical` still pops; state survives a restart of the scratch shell |
| **C · media** | `verticals/{media.ts,MediaProvider.qml,media.test.ts}` | with a test player: play/pause, next, player choice, each confirmed by readback; no player keeps the slot; `playerctld` not listed; nothing runs while closed |
| **F · night** | `verticals/{night.ts,NightProvider.qml,night.test.ts}` | on tints a scratch nested niri and reads back the kelvin; off restores; a refused gamma is `driver`, not a stuck "on" |
| **G · awake** | `verticals/{awake.ts,AwakeProvider.qml,awake.test.ts}` | `systemd-inhibit --list` shows the lock while on and not after; `setFor` ends on time; off after shell restart |
| **H · record** (N) | `verticals/{record.ts,RecordProvider.qml,record.test.ts}` | start → pid file → on; stop → playable mp4, off; a recording started by the keybind reads as on; a killed encoder reads as failed; the shell is absent from the video |
| **D · rotate** (N activated) | `verticals/{sensors.ts,SensorsProvider.qml,rotate.ts,RotateProvider.qml,displays.ts,DisplaysProvider.qml}` and their tests | `ctlStep` tests: `auto` never opens a prompt, never touches rules, waits for a user job, a prompt and the built-in, keeps the latest; the [displays VM test](../tests/displays-vm/test.py) still passes, and the [sensors VM test](../tests/sensors-vm/test.py) |
| **E · auto-brightness** (N activated) | `verticals/{display.ts,DisplayProvider.qml,ambient.ts,ambient.test.ts}`, `BrightnessModule.qml`, `controls/DisplaysList.qml`, `controlcenter/ambient.json` | curve, offset on release, external writes, dead band and floor tested in TS and in the sensors VM; no light sensor → no switch and today's slider |
| **I · tailscale** (operator granted) | `verticals/{tailscale.ts,TailscaleProvider.qml,tailscale.test.ts}` | parses `Running / Stopped / NeedsLogin` from recorded bus lines; without the operator `setConnected` is `denied` with the hint; the stream runs only while held. `down` is tested against recorded output, **not** run on the device over ssh |
| **J · syncthing** | `verticals/{syncthing.ts,SyncthingProvider.qml,syncthing.test.ts}` | key read from a fixture `config.xml`; pause/resume against a scratch Syncthing on another port with its own `--home` under `/tmp`, never the live one; the key appears in no argv, log or `controls read` |

## decisions for the user

1. **activate once for N**: `hardware.sensor.iio.enable` (a root daemon that sleeps until a control claims a sensor) and `--operator=bdsqqq` (lets the desktop user run `tailscale up/down` without sudo). without the first, D and E don't start; without the second, Tailscale stays read-only.
2. **keep awake has nothing to hold off today**: no idle daemon runs and logind has no idle action. build it anyway (cheap, slice G), add an idle policy first (blank / suspend on battery; a separate design), or drop it from this track?
3. **auto-rotate while a game is open**: held (proposed) or allowed?
4. **a manual orientation pick turns auto-rotate off** (proposed), rather than being overridden at the next tilt.
5. **record sound by default** (the default sink's monitor), and whether record earns a tile before its frame cost is measured.
6. **default order**: new rows below the sliders (proposed, nothing existing moves) or above them. either is a `layout.json` edit afterwards.
