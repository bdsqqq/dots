# one Wi-Fi control, many sizes

**proposal · [rollout](./DESIGN.md#device-slices).** move Wi-Fi from a disc to a wide card by editing one slot. a tap can now unfold the card instead of switching the radio. hold either one and you get the same switch, network list and **Wi-Fi settings…**. removing the slot doesn't remove Wi-Fi from search or settings.

borrow the [Control Center anatomy](https://developer.apple.com/design/human-interface-guidelines/controls): action, state, title and symbol. a [ControlWidget](https://developer.apple.com/documentation/swiftui/controlwidget) supplies a [toggle](https://developer.apple.com/documentation/widgetkit/controlwidgettoggle) or [button](https://developer.apple.com/documentation/widgetkit/controlwidgetbutton) template; the system chooses what fits. borrow [widget families](https://developer.apple.com/documentation/widgetkit/widgetfamily) for size-dependent detail. the dimensions and gestures below are ours.

## the vertical owns behavior

`wifi.invoke("setEnabled", false)` and `qs ipc call controls invoke wifi setEnabled false` must reach **one** checked operation. a toggle requests an absolute state, never a blind inversion in the driver. `qs ipc call controls detail wifi` is navigation, not a mutation.

```ts
type Family = "disc" | "pill" | "member" | "card"
type NetworkRow = { id: string; name: string; signal: number; security: string; known: boolean }
type Wifi = { enabled: boolean; current: string | null; scanning: boolean; networks: readonly NetworkRow[] }
type Start = { accepted: string } | { error: "invalid" | "busy" | "stale" | "denied" | "unavailable" }
type Op<T> = { parse(raw: unknown): T | undefined; start(input: T): Start }
type Call<A> = { [K in keyof A]: { op: K; input: A[K] } }[keyof A]
type RangeControl<A> = { percent: number; min: number; max: number; change(p: number): Call<A> }
type Row<A> = { key: string; label: string; detail?: string } & (
  | { kind: "status" } | { kind: "choice"; checked: boolean; action: Call<A> }
  | { kind: "button"; action: Call<A> } | { kind: "range"; control: RangeControl<A> }
)
type Section<A> = { title: string; rows: readonly Row<A>[] }
type Vertical<S, A> = {
  id: string; title: string; keywords: readonly string[]; supports: readonly Family[]
  ops: { [K in keyof A]: Op<A[K]> }
  face(s: S): { symbol: SymbolName | { mark: string }; value?: number; summary: string }
  toggle?: (s: S) => { on: boolean; change(next: boolean): Call<A> }
  range?: (s: S) => RangeControl<A>
  sections(s: S, view: "detail" | "settings"): readonly Section<A>[]
}
type WifiControl = Vertical<Wifi, { setEnabled: boolean; connect: string; disconnect: null }>
type Bound<A> = { invoke<K extends keyof A>(op: K, input: A[K]): Start }
```

bind each definition to its provider once. infer `A` from its parsers; `WifiControl` illustrates the result. use a literal registry for IDs. keep parsers, labels and section builders together in erasable TS; bundle as `verticals/Logic.js` via [the Node renderer](../launcher/build.ts). no QML or commands in layout data.

- Wi-Fi maps `enabled` to `wifi` / `wifi.slash` and `setEnabled(next)`; a network row emits `connect(id)`. Bluetooth adds `setConnected({id, connected})` and `setScanning(bool)`. sound binds `selectOutput(id)`, `setMuted(bool | "toggle")` and `setVolume({id?, percent, unmute?})`; display `setBrightness(percent)`; battery `setMode(profile)`. convert normalized slider values at the view boundary.
- [shell.qml](../shell.qml) owns one registry **outside** [per-output hosts](../shell.qml:286). lift [network](../NetworkModule.qml), [Bluetooth](../BluetoothModule.qml), [brightness](../BrightnessModule.qml) and [battery](../BatteryModule.qml) into headless providers; move [sink tracking](../shell.qml:129) and [output choice](../ControlCenter.qml:366) into sound. no timers per tile, page or screen. share one scan across visible consumers; release on last close, power-off or timeout.
- registry supplies reactive `loading | unavailable(reason) | ready(S)` plus pending request and last failure. pass a bound vertical, `ink` and `outer` explicitly; renderers emit intents, never walk parents, poll or navigate. the host owns focus, expansion, scroll and slider preview. supplied test state (including `false`, `0`, `[]`) starts no I/O.
- expose `Bound.invoke` to views, not `ops.start`. [IPC](https://quickshell.org/docs/v0.3.2/types/Quickshell.Io/IpcHandler/) decodes a JSON argument and returns JSON text. resolve only registered IDs/ops. all paths run the same parser (`undefined` rejects), availability, bounds, target membership and busy checks before dispatch.
- `controls read wifi` returns current state and public choices with opaque row IDs, not indices. invoke `connect` with a JSON string ID. reject retired handles, including recycled sink IDs. never interpolate input into a command or log networks, addresses or credentials.
- `accepted` is a request ID, **not** applied. serialize conflicting writes per provider: a second one is refused as busy, unless its op `replaces` the first or waits for it (`during`, [vertical.ts](../verticals/vertical.ts)). `controls status <request>` and views observe the same pending → applied (fresh matching readback) or failed (denied, disappeared, timeout, driver error). keep recent results bounded; report unknown IDs. ignore older polls, show partial effects, keep errors and retry in place. dismissal doesn't cancel a submitted change.

## place it

edit tracked `modules/quickshell/controlcenter/layout.json` through the [live directory link](../default.nix:16). the first five slots of the handheld default:

```json
{
  "slots": [
    { "key": "links", "size": "2x2", "group": "connectivity", "ids": ["wifi", "bluetooth", "network"] },
    { "key": "tailnet", "size": "2x1", "id": "tailscale" },
    { "key": "sync", "size": "2x1", "id": "syncthing" },
    { "key": "screen", "size": "4x1", "id": "display", "with": ["night"] },
    { "key": "volume", "size": "4x1", "id": "sound", "with": ["mic"] }
  ]
}
```

to get a Wi-Fi title that unfolds, add `{ "key": "nearby", "size": "4x1", "id": "wifi" }`. change just `size` to `1x1` for the disc. both can coexist with the group.

- **`with`: one card, several verticals.** a slot with one `id` may host others: their switch and rows sit under its own in its card ([`Guests.qml`](../controls/Guests.qml), each the hosted vertical's own [detail card](../controls/DetailCard.qml) without the back chevron), and `controls detail mic` opens that card. definition, ops, checks, launcher entries and ipc don't change, only the place. a vertical that also has a tile opens from its tile. one with a `sign` leaves a small mark on the host's tile: the sound tile shows a struck-out microphone, only while the default one is known to be muted. to give the microphone its tile back, add `{ "key": "mic", "size": "1x1", "id": "mic" }` and drop the `with`.
- ordered, nonempty `slots`. unique nonempty string `key` identifies a **placement**, not a provider. one `id` for `1x1`, `2x1`, `4x1`; only `2x2` takes a `group` label and 2–7 distinct `ids`; the one keyed `links` draws the Wi-Fi and Bluetooth radios, so it must name both. repeating a vertical across slots is intentional. all verticals below support all four families, detail and settings. reject unknown fields, unsupported pairs and mixed shapes. a known vertical that isn't built yet is valid and isn't drawn ([ten more](./CONTROLS-2.md#layout)).
- one [FileView](https://quickshell.org/docs/v0.3.2/types/Quickshell.Io/FileView/) at `Quickshell.shellPath("controlcenter/layout.json")`: `watchChanges`, debounce `fileChanged` → `reload()`. validate the latest complete read in TS, then swap atomically after active gestures finish. test rename saves. log path, offending value and rule (`slots[2].id: unknown "wfi"`); keep last good, or start with a safe Wi-Fi disc. never write back. no rebuild for JSON edits.
- generalize [grid.ts](../controlcenter/grid.ts) from named rectangles to `key → rect`. first free contiguous footprint in row-major order, starting at the previous origin's next cell; no backfill ahead of earlier slots. 4 × 88, gap 12, padding 16 (420); below 420 use two flexible columns, cap spans at two. center discs at ≤88. below 220 use single-column rows. wrap controls before shrinking hits.
- **expansion never reflows the grid** ([14](./refs/14-expand-rest.jpg) → [15](./refs/15-expand-morph.jpg) → [16](./refs/16-expand-open.jpg)). the source slot keeps its rect and stays reserved (empty while the card is out: the card is the tile). the expansion lifts to a level-3 sibling above the grid and grows from the source rect to its preferred size, morphing outline + radii on the F1 spring while content crossfades (ref 15: a round lens mid-flight; 16: the card settled over neighbours). open like a menu: keep the source's outer edge and grow toward the panel's center horizontally, keep its top and open down (16: the tile keeps its top-right corner, the card opens left and down), then clamp inside the panel; neighbours stay put underneath, dimmed and blurred by the lens. collapse reverses into the same slot. a reload waits for the card to collapse, a flick to end and every finger to lift, so it never rebinds the tile a drag is on.
- build validator + packer via [controlcenter/build.ts](../controlcenter/build.ts) → `GridLogic.js`. keep gaps clear. scroll/recede whole bands (cut only where no tile crosses); batch at most [five disjoint shapes](../primitives/LiquidGlass.qml) per draw per depth. move paint and hits together, not scroll extent.

## what a tap does

| slot (width × height) | presentation | short press |
| --- | --- | --- |
| 1×1 | disc, state glyph, accessible title + value | toggle if declared, otherwise detail |
| 2×1 | pill, leading glyph, title over summary | same primary; chevron opens detail. with both toggle and range, split glyph (toggle) from label (detail), e.g. mute vs output |
| 2×2 | one rounded group, flat discs, no text strip | big discs act like 1×1; cluster discloses **all** members, even when radios are off |
| 4×1 without range | [header](../controls/CardHeader.qml), summary, optional separate switch | title [unfolds](../controls/Accordion.qml) a preview of the first section in place; repeat collapses. chevron opens detail |
| 4×1 with range | 44-high header, %, optional switch; 44-high [track](../controls/Slider.qml) like [12](./refs/12-macos-control-center.jpg) | title opens detail; track adjusts on release; switch only toggles |

**connectivity.** match [9](./refs/9-ios-control-center.jpg): at 188 square use radius 36, inset 16, three 68px discs separated by 20. the first three IDs fill top left, top right and bottom left. (today's tile still draws Wi-Fi and Bluetooth over a status strip.)

bottom right is one 68px “more” target. preview remaining IDs in order as up to four 30px mini-discs in a 2×2 lattice. here: Tailscale (VPN mark) and Syncthing ([sync arrows](../symbols/names.ts:10)) above a chevron. no filler or tiny buttons. with no extras keep disclosure alone. never hard-code the group name.

expand that same group toward [10](./refs/10-ios-cc-connectivity.jpg): back row, two columns of large member cells, glyph above title/status, explicit switch when supported and chevron. stack when tight. one expansion at a time. no pretend airplane, cellular, AirDrop, focus or night-light switches. blue + changed glyph + checked state for on, grey for off, pulse pending; disable only the unavailable action, not inspection. light [glass ink](./MATERIAL.md#back-to-front-per-output) in both themes, no contrast gate.

**hold any vertical → its one detail card.** stationary 450 ms anywhere on the presentation, including switch or track, cancels preview and consumes release (no toggle, unfold or write). movement past [axis slop](../controls/Slider.qml:53) cancels hold: horizontal control drag wins, vertical flick scrolls. group chrome isn't a vertical; hold it to expand. never dispatch twice: the item that would take the click times the hold ([HoldArea](../controls/HoldArea.qml), or a control's `holdEnabled`).

- provide a separate ≥44×44 chevron on pills, headers and expanded members. on a standalone toggle disc reserve the bottom-right 44px square for a small chevron, excluding it from the primary hit. grouped discs also have the cluster → member chevron path. every hit ≥44×44; no overlapping switch margins. Menu/Shift+F10 or controller X opens detail directly on the focused vertical.
- promote the exact `(slot key, vertical id)` or launcher result rect and [four radii](../primitives/Frame.qml) into one [matched shape](./MATERIAL.md#materialize-vs-morph); hide only its source. lift one level-3 sibling above the stopped host, blur the live composite of levels 1–2 over the shared backdrop, excluding source and picker. no second output capture. reverse to that placement, not another sound slot. if absent, materialize/dismiss in place. snap for reduced motion.
- clamp inside the host. pin title + controls and **{title} settings…** around scrolling [rows](../controls/MenuItem.qml) with current checkmark. trap focus, include picker in the input mask; leave outside the control panel click-through. applied single choice, outside tap within host or Esc/B returns to source (nearest survivor on reload). adjustments stay open. never stack pickers.

## same sections, more room

render the same toggle/range and section rows in both hosts. distinguish off, loading, empty and failed. page additions belong to the vertical, not a second switch on ID in the window.

| vertical / source | detail | settings adds |
| --- | --- | --- |
| `wifi` · [NetworkManager](../../../hosts/lgo-z2e/default.nix:162) | power, current first, available by signal with security, select to connect ([11](./refs/11-ios-cc-wifi-menu.jpg)) | split known/other, full names, signal %, security, disconnect current. bind [network objects](https://quickshell.org/docs/v0.3.2/types/Quickshell.Networking/Network/) rather than [splitting SSIDs](../NetworkModule.qml:38). report credentials required; no secrets over IPC |
| `bluetooth` · [BlueZ](../../bluetooth/default.nix) | power, [scan/stop](https://quickshell.org/docs/v0.3.2/types/Quickshell.Bluetooth/BluetoothAdapter/), paired devices, connect/disconnect per device, battery when [reported](https://quickshell.org/docs/v0.3.2/types/Quickshell.Bluetooth/BluetoothDevice/) ([13](./refs/13-macos-bluetooth-menu.jpg)) | separate nearby from paired, addresses and connection state. don't imply discovery pairs devices |
| `sound` · [PipeWire](../ControlCenter.qml:361) | mute, volume 0–100, choose non-stream output | full device descriptions and per-output levels. default slider preserves mute; the launcher's volume asks for `unmute`, which comes after the level |
| `display` · [brightnessctl](../BrightnessModule.qml:20) | brightness 3–100% | exact integer stepper, presets and panel minimum; `displays.setBrightness` hands the built-in's level here |
| `battery` · [BAT0 + Legion](../BatteryModule.qml:68) | %, charging state, measured W, select power-saver/balanced/performance | platform profile, CPU preference/boost and GPU policy readback; custom is observed, never writable |
| `network` · [same NM provider](https://quickshell.org/docs/v0.3.2/types/Quickshell.Networking/Networking/) | reported connectivity (unknown ≠ offline), connected interfaces | all interfaces, type/state and recheck when supported |
| `tailscale` · [host CLI](../../../hosts/lgo-z2e/default.nix:311) | [status --json](https://tailscale.com/docs/reference/tailscale-cli), backend state, refresh | local addresses and reported peer online state. read-only, no operator privilege assumed |
| `displays` · [niri outputs](../verticals/DisplaysProvider.qml) | the brightness tile (the primary display's level; "N displays" with two or more) opens a list: one row per display with its brightness slider (backlight, or DDC/CI for externals; "no brightness control" otherwise), "off" with a quick "Turn on", a chevron to its page, "Swap displays" (asks when it turns the built-in off). the page: resolution, refresh ("up to N Hz" with variable refresh rate on), vrr where supported, orientation, scale, "use as primary display" (popups open there, it sits at 0,0, games move there), per external "when connected": extend / replace built-in / mirror built-in (wl-mirror; laggy, not for games), "remember orientation and scale", move games here, on/off (off asks first) | the same rows; flips and exact scale over ipc only |
| `syncthing` · [system service](../../syncthing/default.nix:71) | service active/inactive/failed, refresh | `systemctl show syncthing.service` substate, result and last transition. service health isn't sync progress |

## launcher and settings

- project registry metadata into [launcher results](../launcher/results.ts). `wifi` opens the same picker **in the launcher** from the result row; keep query/selection on back. `wifi settings` routes directly. replace [duplicate steps](../launcher/commands.ts) with typed calls for migrated commands; retain tags, choices, percent shortcuts and unrelated `exec`. close on applied, not on dispatch.
- a vertical with a range (`display`, `sound`) renders its **live slider inline** as the launcher row once its step is entered (`brightness`, `volume`): the same `Slider` and knob lens as the control center, bound to the provider, left/right adjusting while focused. the `set to N%` rows stay below it as shortcuts, and typing a number still jumps there.
- IPC detail requests [controls ownership](../primitives/surfaces.ts) first; show on grant even without a configured slot. discard superseded requests. only the invoking output (focused output for IPC) hosts the picker and grabs keys.
- card footer, launcher and `qs ipc call settings open wifi` share one route. reject unknown IDs before dismissal. close the requesting overlay, release its keyboard grab, clear filters, select the page, focus its first control. latest request wins. settings isn't an overlay owner; controls can subsequently open above it.

### one window

- one transparent [FloatingWindow](https://quickshell.org/docs/v0.3.2/types/Quickshell/FloatingWindow/) at shell root, not a layer or per-output variant. title `Shell Settings` before mapping. open focused, floating, [centered](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/docs/wiki/Configuration:-Window-Rules.md#default-floating-position) at 960×640 on 1280×800. clamp to work area. drag header, resize edges. on repeat unminimize and [focus by ID](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/niri-ipc/src/lib.rs#L403-L407) using [niri events](../NiriState.qml) matched by shell PID + title. close button or WM close hides only this window.
- follow [System Settings](https://support.apple.com/guide/mac-help/change-system-settings-mh15217/26/mac/26) and [HIG](https://developer.apple.com/design/human-interface-guidelines/settings): inset 12, 240-wide glass sidebar with pinned [search](https://support.apple.com/guide/mac-help/find-system-settings-mchl8d10839d/26/mac/26) over all registered verticals. filter title, synonyms and option names, not nearby device data. selection drives [one detail pane](https://developer.apple.com/documentation/swiftui/navigationsplitview) of flat [grouped rows](https://developer.apple.com/documentation/swiftui/formstyle/grouped), labels left, controls right. below 720 show list **or** page with back. [scroll edges](../primitives/ScrollEdge.qml) under pinned chrome only.
- extend just the content background behind the floating sidebar, never its controls ([AppKit 310 4:19](https://developer.apple.com/videos/play/wwdc2025/310/?time=259), [SwiftUI 323 3:33](https://developer.apple.com/videos/play/wwdc2025/323/?time=213), [design system 356 12:40](https://developer.apple.com/videos/play/wwdc2025/356/?time=760)). one compositor glass plane: dark translucent face, lighter inset sidebar tint and rim, flat selection and groups. no stacked lenses.

### glass without self-capture

- **use live niri blur, not output refraction.** [include](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/docs/wiki/Configuration:-Include.md) live `modules/niri/settings.kdl` after the [generic xray rule](../../niri/home.nix:17). `window-rule`: match exact title plus observed app-id, `open-floating true`, `open-focused true`, `opacity 1.0`, radius 24, clip to geometry, [background-effect](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/docs/wiki/Configuration:-Window-Rules.md#background-effect) with `blur true` and `xray false` to see windows, not just wallpaper.
- niri main at `1c42182a` supports `block-out-from "screen-capture" kind="hide"` for [windows too](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/docs/wiki/Configuration:-Window-Rules.md#L613-L633) ([render path](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/src/layout/tile.rs#L1369-L1372)). **don't use it here**: settings never captures itself, needs no [output origin](../primitives/GlassBackdrop.qml), and remains visible to captures instead of exposing whatever it covers. keep layer exclusions separate.

### focus and checks

one active host. grid [on-demand](https://quickshell.org/docs/v0.3.2/types/Quickshell.Wayland/WlrKeyboardFocus/) for touch, exclusive on keyboard/controller entry or picker, release on exit. Tab/shoulders cycle regions, arrows/D-pad move spatially and reveal focus, left/right adjust focused tracks, Enter/A activates, Ctrl+F searches. Esc/B backs out one level (picker, expansion, filter, compact page), then closes. visible ring, names, checked/busy states. map pad buttons to the same key actions at the host boundary; never listen globally.

**prove before shipping.** I THINK(?) the main risks are [experimental non-xray blur](https://github.com/niri-wm/niri/blob/1c42182a3e4bc9718dfbd7075c3a18247b14f07c/docs/wiki/Configuration:-Window-Rules.md#L1079-L1089), app-id at first configure and physical pad mapping. inspect `niri msg windows`, validate KDL, move over video at 1.5× and test actual buttons over a game. fall back to opaque dark fill if blur fails. compare direct, IPC and launcher effects for success, denial, stale devices and out-of-range values; test one scan with two hosts, rename during hold and rapid page changes.

## displays

**shipped on lgo-z2e.** the `displays` vertical ([displays.ts](../verticals/displays.ts), [provider](../verticals/DisplaysProvider.qml)) drives niri's outputs through `niri msg output <name> …`, a temporary change niri keeps until its config changes that output's block. what should survive a replug lives in tracked [controlcenter/displays.json](../controlcenter/displays.json), next to `layout.json` and written by the shell itself: one entry per monitor keyed by `make` + `model`, never a serial (`connect`: extend / replace / mirror, with an old `builtinOff: true` read as replace; `remember`, and with `remember` the last kept `transform`, `scale`, `mode`), and `primary`, a make+model hash (absent: the built-in). edits by hand reload live; garbage entries are dropped.

- **tile → list → page.** there is no displays tile. the brightness tile (`screen` in `layout.json`) shows the primary display's level, and with two or more connected its title counts them ("display · 2 displays"). **tap** its header or **hold** it anywhere: the [list](../controls/DisplaysList.qml), a row per display with its slider and, below, "Swap displays" (panel on ↔ external only, on before off). a row's chevron opens that display's page; back returns to the list, then to the tile.
- **one brightness operation.** the tile, the list and the launcher all call `displays.setBrightness({ output, percent })`; `output` may be `primary`. the built-in's goes on to `display.setBrightness` (at least 3%, and auto-brightness keeps what you chose), an external's over DDC/CI (0–100%). the latest one wins.
- **from a keyboard.** `qs ipc call controls detail displays` and **Mod+Shift+C** open the list, also with no `screen` slot in `layout.json`: the card then grows from the panel's top right. **Mod+C** toggles the control center.
- **off asks first.** a page's "On" switch turning a display off, the list's swap when it would turn the panel off, and the launcher's "turn off built-in display" / "swap displays" (`kind: "confirm"`) ask before acting. turning on never asks; a rule's auto-off on connect doesn't either. the keep prompt still follows: the question guards intent, the prompt guards a black external.
- **tap-to-wake.** while the panel is off (only then), [wake-touch.sh](../verticals/wake-touch.sh) grabs its touchscreen (the largest one, as `lisgd-niri` picks) with `evtest --grab`; the first touch turns the panel on, no question. the grab keeps that touch, and anything before it, from reaching niri, which otherwise maps the dark panel's touches onto the first output (the external). it holds the grab until that finger lifts. lisgd's edge swipes don't fire while the panel is off.
- **refresh.** niri's modes are fixed rates. with variable refresh rate on (`vrr_enabled`), the mode's rate is the most the panel runs at and the list says "up to 144 Hz"; off, "144 Hz". the switch runs `niri msg output <name> vrr on|off` (no `--on-demand`) through the same queue and readback, without the keep prompt.
- **guards.** asked to turn off the only screen that's on, `setEnabled` sleeps it instead, also while a prompt is open; any input wakes it. a queued off that finds nothing else on by its turn is `denied` ("last display on"); a change undone or dropped by a revert is `reverted` ("changed back"). orientation, scale and resolution changes, and the panel going off, open "Keep this display setting?" on the affected and the focused output; Revert or 15 s runs the undo through the same checks.
- **hotplug.** udev drm events (debounced 400 ms, only while they arrive) reread outputs; niri's event stream has no output events. a newly seen monitor with a rule gets its mode/scale/orientation, then the panel off if asked. no external left and the panel off: the panel turns on at its last orientation, also at shell start. outputs sit side by side, top-aligned, panel left.
