# frames and stained glass

## bluf

let `Frame` own the inset and the four corners. pass its resolved geometry to the next real surface, not through the visual tree.
use the same outline for fill, rim and [niri blur](./RESEARCH.md:44). keep glass dark in both themes.
prove it on the volume OSD. leave the launcher opaque and the gaps between control center cards clear.
try merging two cards last, without moving controls or combining windows.

## frame contract

- **default:** `Frame` takes a role (card), `outer: FrameMetrics` (null), and content. it insets content once by padding + border and adds twice that to implicit size. remove the caller's [duplicate margins and size allowance](../ControlCenter.qml:165) on migration. leave [Surface](../primitives/Surface.qml:17) compatible for unmigrated callers.
- **choices:** `material` = solid (default), glass or highlight; `fit` = nested (default), force, cover, start or end. use one fit enum, not `force` plus three cover flags ([exhaustive-state-modeling](../../../../igorbedesqui.com/packages/pattern-language/exhaustive-state-modeling.md:12)). reject covers without `outer`.
- **overrides:** declared radius, uniform padding, inside border width, signed margin (0) and four-bit corner mask (all on). zero is a value. the caller lays out the margin; share that binding with the resolver. don't include directional text spacing in the math [per the blueprint](./RESEARCH.md:28).
- **handoff:** publish read-only `metrics` (four fitted radii, padding, border). bind `outer: card.metrics` at composition, including inside delegates. [inject-at-the-boundary](../../../../igorbedesqui.com/packages/pattern-language/inject-at-the-boundary.md:11) rules out walking `parent`, attached ancestor discovery or a global current frame: inserting a [clip box](../controls/Accordion.qml:97) must not change the answer. wrappers [carry, don't interpret](../../../../igorbedesqui.com/packages/pattern-language/carry-dont-interpret.md:20) metrics. start a new root across unrelated gaps.

### resolution, in logical px

adapt [Ariakit's `ak-frame`](./RESEARCH.md:18) per corner. let `D` be the nonnegative declared radius, `R` the matching resolved outer radius, `P` outer padding, `B` outer border and `M` own margin. set `i = P + B + M`.

1. root or force: use `D`. force `D = 0` for square stages.
2. nested: use `max(min(2, D), max(0, R − i))` below 16; use `D` at or above 16. choose 2 for the floor and 16 for [the inferred switch](./RESEARCH.md:21).
3. [covers](./RESEARCH.md:31) replace `M` with `−P` on touching edges. extend both sides and the top (start), bottom (end) or both (cover). use `max(0, R − B)` exactly there, no floor; square the other corners.
4. apply the explicit mask last (off → 0), then cap each radius at half the shorter side [as in ConcavePanel](../primitives/ConcavePanel.qml:16). publish that result, not `D`. mask artwork that reaches the corners with the same outline.

**row example:** a 20px card with a 16px content inset puts its text at x=16. extend only the highlight 8px left and right: `i = 16 − 8 = 8`, radius 12. no vertical expansion. keep [label and hit box](../controls/MenuItem.qml:48) fixed and the [accordion clip](../controls/Accordion.qml:95) wide. this is a horizontal alignment rule, not a claim that interior rows touch the card's top.

## token table

proposed `Tokens.qml` role pairs use the [spacing](../design/Tokens.qml:71), [layout](../design/Tokens.qml:110) and [radius](../design/Tokens.qml:126) scales. padding below excludes the inside border. keep net insets constant when adding a border: subtract its width from padding. a decorative rim consumes **zero** layout space.

| role | declared radius / padding | border | visible change or constraint |
| --- | ---: | ---: | --- |
| bar | 0 / 0 | 0 | keep [32 high, left 8 / right 12](../Bar.qml:44); rim on bottom only |
| notification stack | 8 / 0 | 0 | keep [bottom-left curve and reverse joins](../NotificationPopups.qml:107); [16 per item](../NotificationItem.qml:14) |
| card, OSD | 20 / 16 | 0 | replace [1px stroke](../primitives/Surface.qml:69) and shadow with rim; solid bordered variant 20 / 15 |
| launcher panel | 24 / 7 | 1 | preserve [8 net](../launcher/Launcher.qml:229); no glass |
| field, result | 8 / 0 | 0 | nested at 8 → 16 instead of [8](../launcher/ResultList.qml:47); keep [40px field, 12 side inset and focus stroke](../launcher/Launcher.qml:269) as internal chrome |
| row highlight | 8 / 0 | 0 | 12 instead of [radiusInner = 4](../design/Tokens.qml:136); keep 32 high, [launcher results 44](../launcher/ResultList.qml:23) |
| control / pill | 20 / 0 | 0 | force; keep [button size padding](../controls/Button.qml:55), [switch](../controls/Switch.qml:64) and [slider](../controls/Slider.qml:89) half-height geometry |

## glass contract

(superseded for material `glass` by [liquid glass (revised)](#liquid-glass-revised); kept for other materials.) `Frame` paints; its transparent `PanelWindow` owns `BackgroundEffect.blurRegion`. use a `FrameRegion` adapter per glass frame: bind [Region.item and all four radii](./RESEARCH.md:48) to the painted item and its metrics, never to role constants. combine visible regions, intersect scrolling groups with their viewport, return null when empty or disabled. keep [input masks](../overlays/OverlayHost.qml:32) independent. the OSD host follows `osdLoader.item`, including [unload](../overlays/OverlayHost.qml:145).

- **control center:** make each [card](../ControlCenter.qml:165) glass, not the [transparent screen-height container](../ControlCenter.qml:118). expose each module's frame to the window; update region positions on scroll and expansion. no blur in the gaps.
- **notifications:** match each [reverse arc](../NotificationPopups.qml:133) by combining its corner square minus a quarter disk with the body. drive arc, subtraction and continuous rim from one radius and animated height. don't blur a [bounding box](../primitives/ConcavePanel.qml:175).
- **palette:** propose `glassTint` black at 80% dark / 86% light, `glassRim` white at 16% / 22%, 1px inside exposed edges. use [bezel foreground, hover and pressed](../design/Tokens.qml:120) in both modes; lift glass muted ink to `#B8B8B8`. pass a dark palette through labels, symbols, tracks and rows on glass, not a global mode change. keep [legacy `glass`](../design/Tokens.qml:60) and screen corners untouched. fallback: opaque black, no blur.
- **xray on** everywhere: [wallpaper only](./RESEARCH.md:53), not windows. retire the [notification override including 0.95 opacity](../../niri/home.nix:54) with that migration so the frame controls opacity and blur bounds. no new layer rules.
- **merging:** try [MultiEffect, not a custom shader](./RESEARCH.md:60). in one control center window, blur a mask of two neighboring silhouettes, then use it as a thresholded mask for one tint. derive the rim from two nearby thresholds; never blur text. keep compositor blur on the original union; the bridge is tint only. disable if a seam shows. defer [smooth-min distance fields and refraction](./RESEARCH.md:66); no `qsb` dependency or cross-window capture.

## liquid glass (revised)

the stained-glass OSD (black tint over niri blur) was rejected: "that is NOT tinted glass". the target is iOS 26 dark liquid glass: a near-black face, a flat undisplaced centre, a bevel in the outer ~12px that refracts and **mirrors** what's behind it, a hairline rim and a faint shadow. this supersedes the glass contract above for material `glass`; the FrameRegion/BackgroundEffect path stays for other materials.

- **shader:** [liquidglass.frag](../primitives/shaders/liquidglass.frag) ports [the-best-liquid-glass](./RESEARCH.md:77) (MIT): rounded-rect SDF with the frame's four resolved radii, Snell refraction through a squircle bevel, Fresnel, contact ring, glare, rim. refraction is strong enough (and noInvert off) that rim pixels sample past the middle, which flips edge content. `mapAll` is the seam for smooth-min merging later. tuned values live in [`liquidGlass`](../design/Tokens.qml:136).
- **backdrop: live.** (superseded the per-showing snapshot, 2026-12-17.) [OverlayHost](../overlays/OverlayHost.qml:40) maps fully transparent, waits for the first `ScreencopyView` frame, then reveals the OSD; the capture keeps following the output while mapped. niri after [689c1e91](https://github.com/niri-wm/niri/pull/4800) hides the glass layers from capture ([layer rule](../../niri/home.nix)), so there's no feedback loop. [`liveBackdrop: false`](../design/Tokens.qml) restores one frozen frame per showing.
- **no niri blur:** the reference has no frost, and blur behind a 0.88 veil only greys the face. the host covers the whole output ([exclusionMode Ignore](../overlays/OverlayHost.qml:93)) so its coordinates are the snapshot's; `topInset` keeps the OSD below the bar.
- **fallback:** no frame within [150ms](../overlays/OverlayHost.qml:61) → the opaque black face, no texture.
- **build:** Qt 6 ShaderEffect needs a `.qsb`. [build-shaders.ts](../primitives/build-shaders.ts) compiles it with `qsb` from nixpkgs and commits it, since the shell runs from the working tree; `--check` fails on a stale file.
- **follow-up:** live refraction once niri ships a layer-rule that hides a layer from screencopy (`kind="hide"`-style, not block-out). then `live: true` without the feedback loop; budget GPU per frame.

## slices

[keep behavior and tests together](../../../../igorbedesqui.com/packages/pattern-language/colocate-by-behavior.md:22). each slice: [lint each changed QML file](../justfile:20), live-reload on [lgo-z2e's working tree](../default.nix:12), screenshot before/after in both modes over patterned wallpaper. check narrow and wide layouts. tests below are proposed unless linked.

1. **volume only** — `design/Tokens.qml`, `primitives/{Frame,FrameMetrics,FrameRegion}.qml`, `overlays/{OverlayHost,OsdVolume}.qml`, `controls/Slider.qml`, `primitives/{T,tst_frame}.qml`. test root, size cap and null region on unload (content on glass is always light ink, see [MATERIAL.md](./MATERIAL.md)). capture [volume.showOsd](../shell.qml:188), muted and dragging; check corners, outside clicks and [timeout](../shell.qml:28). rollback: restore OSD `Surface` and detach host blur.
2. **launcher nesting** — `launcher/{Launcher,ResultList}.qml`, frame and its test. test 15/16 cutoff, floor, force, bordered covers, start/end masks and three levels. run [launcher.test.ts](../launcher/launcher.test.ts:1) with `node --experimental-strip-types --test`. capture search, back step and last selection; test focus, scrolling and outside tap. rollback: restore launcher margins and rectangles.
3. **control center** — `ControlCenter.qml`, `{Network,Bluetooth,Brightness,Battery}Module.qml`, `controls/{Accordion,MenuItem,CardHeader,Button,Switch}.qml`, `primitives/FrameRegion.qml`, frame test. test 16/8/12 row geometry and clipped union. capture expanded sound and scrolled battery; check light-mode ink, hover, selection, switch and drag. rollback: restore solid cards and previous row backgrounds; detach union.
4. **bezel** — `Bar.qml`, `NotificationPopups.qml`, `NotificationItem.qml`, `primitives/FrameRegion.qml`, `../niri/home.nix`. test square-minus-disk joins; [evaluate lgo-z2e and build affected home activation](../../../AGENTS.md:71) before authorized rollout. capture fullscreen bar, stacked, dismissing and empty notifications; verify no blur outside joins or changed click targets. rollback: restore black fills and original layer rule together.
5. **optional join** — `ControlCenter.qml`, `primitives/GlassJoin.qml`. compare off/on shots at rest, mid-expansion and while scrolling two cards. reject double rims, blurred text or missed frames. rollback: disable the join; keep independent frame paint and regions.

## risks and open questions

- I THINK(?) moving nested items may need explicit window-coordinate bindings for blur. verify during a flick, not just after it stops; [the device probe](./RESEARCH.md:44) covered a rounded panel only.
- I THINK(?) the proposed tint and muted ink need tuning over bright wallpaper. check disabled controls too. if the [threshold approach](./RESEARCH.md:72) can't draw a stable rim within the device's frame budget, stop at slice 4.

## liquid glass rollout

use [the OSD material](#liquid-glass-revised) on **all four surfaces**, including the launcher. this replaces the opaque-launcher, clear-gap and optional-join decisions above. keep the [near-black face, mirrored bevel](../design/Tokens.qml:136) and [glassInk](../design/Tokens.qml:170) in both modes. merge touching shapes within a window, never across windows.

### one source per window

- extract [OverlayHost's capture](../overlays/OverlayHost.qml:40) into `primitives/GlassBackdrop.qml`. inputs: `screen`, `mapped` (window visibility), `outputOrigin` (window top-left on that output), optional `wallpaper` URL. expose read-only `texture`, `ready`, `timedOut`, `revealed`. [inject](../../../../igorbedesqui.com/packages/pattern-language/inject-at-the-boundary.md:11) `Frame { material: "glass"; backdrop: bg.texture }` or pass the same texture to the group painter. no parent search, capture in delegates or global last frame.
- capture: map transparent → `ScreencopyView` (`live` per [liveBackdrop](../design/Tokens.qml)) → hidden `ShaderEffectSource` at `sourceSize`. size the provider in logical **output** units, offset by negative `outputOrigin`. account for right anchoring and [reserved bar space](../shell.qml:266); never stretch the entire desktop into a popup. explicitly track resize, inset and [scroll offsets](../primitives/LiquidGlass.qml:24).
- `revealed = mapped && (ready || timedOut)`. until then paint nothing and use an empty input region; afterwards restore the host's normal mask, not the shader bounds. at 150ms latch `texture: null` (opaque black) for this showing. discard late frames. unmap to release and reset; [don't cycle the source while mapped](./RESEARCH.md:96).
- **launcher and control center:** capture live while open. search, expansion and scrolling move the glass over the current desktop. keep the control center [click-through outside its panel](../shell.qml:211).
- **notifications:** capture live while mapped. replace [always mapped](../NotificationPopups.qml:61) with map on first item, unmap after the [last exit](../NotificationPopups.qml:202); keep the server alive. arrivals during exit reuse the mapped capture; the hide rule keeps the previous toast out of it.
- **bar:** capture live, like the rest; windows show through. [swaybg's `/etc/wallpaper.jpg`, fill](../../niri/home.nix:275), centre-cropped per output, stands in when no frame lands within 250ms, and always with `liveBackdrop` off (a frozen capture would keep the login screen). I THINK(?) a fullscreen game under the bar costs a capture per game frame; measure before shipping it to the deck.

### one outline, one rim

- keep [Frame](../primitives/Frame.qml:57) painting singletons by default. for a stack, `grouped: true` suppresses only local glass paint. the host builds `LiquidGlass.shapes` from ordered `{rect, metrics}` pairs (modules expose `frame`); draw once behind content, bounded by their union plus spill, clipped at the viewport. no shaders per row. leave [FrameRegion](../primitives/FrameRegion.qml:1) out of glass.
- pack up to five shapes (the [five cards](../ControlCenter.qml:149)) as `count` and five named `rectN`/`radiiN` pairs in `std140`. bind each as [QML vector4d](../primitives/LiquidGlass.qml:23): local x/y/w/h and resolved TL/TR/BR/BL. unroll the fold; don't depend on QML list → uniform array conversion. skip empty shapes; fall back to individual paint on overflow, never drop a card.
- in [`mapAll`](../primitives/shaders/liquidglass.frag:82) fold [smooth minimum](./RESEARCH.md:72) over signed distances: `min(a,b) − max(k − |a−b|, 0)² / (4k)`. start `k = 24` logical px. midway across an 8px gap, `4 − 6 = −2` (connected); at 16px, `8 − 6 = 2` (clear). use that same field for normals, contact, shadow and rim. aim for a narrow waist, no line through the join.
- **launcher:** split the outer silhouette into two full-width rounded lobes meeting halfway through the [header/list gap](../launcher/Launcher.qml:237). don't union children with a filled enclosing rectangle: it hides the waist. use `panel.metrics` for both lobes (radius 24, net inset 8); pass `outer: panel.metrics` to field, back button and result highlights → radius 16. group the results viewport, not its scrolling delegates. keep the focus stroke and [44px targets](../launcher/ResultList.qml:23).
- **control center:** merge the five card outlines, not the screen-height container. remove duplicate card margins. carry `outer: card.metrics` through the [accordion clip](../controls/Accordion.qml:97); bleed only row paint by 8 with `margin: -8` → [radius 12](../primitives/frame.test.ts:43). pass `ink` through controls and labels, not a global theme change.
- **bezel:** keep [bar](../Bar.qml:28), [screen corners](../ScreenCorners.qml:28) and popups separate: different lifetimes, sources and input regions. keep the 32px bar square with only a bottom rim; leave corner cutouts black. shade the popup as one animated body with [reverse arcs](../NotificationPopups.qml:107) (corner square minus quarter disk), rim only on exposed edges. use the actual bar inset, not [30](../NotificationPopups.qml:12). remove only the [notification blur/0.95 opacity rule](../../niri/home.nix:54); no replacement rule or client blur.

### device slices

for each: [lint changed QML](../justfile:20), regenerate changed shaders and run [build-shaders.ts --check](../primitives/build-shaders.ts:15). on lgo-z2e take before/after screenshots over high-contrast text and stripes in both modes, including forced fallback. compare idle and moving frame times, GPU load and shell CPU against the previous slice.

[surfaces and stacks](./MATERIAL.md#surfaces-and-stacks-hig) supersedes the earlier rollout and [original slices](#slices). start **A, B and D1 in parallel**. after A, F1 can run alongside the other tracks. each line can land separately; keep generated files and tests with their owner. rerun [frame](../primitives/frame.test.ts:1), [knob](../primitives/knob.test.ts:1) and [launcher](../launcher/launcher.test.ts:1) tests at integration.

1. **A · [surface ownership](./MATERIAL.md#back-to-front-per-output)** — `shell.qml`, `overlays/OverlayHost.qml`, `Notification{Popups,Item}.qml`. bottom-center volume; move notices off the right before controls capture. test all arrival orders, narrow fallback, launcher, bar hidden/fullscreen, lingering exit, sender close while parked and empty masks. keep the notification server running.
2. **B · [scroll edges](./MATERIAL.md#scroll-past-the-fold) + launcher** — `primitives/{ScrollEdge.qml,build-shaders.ts,shaders/scrolledge.frag{,.qsb}}`, `launcher/{Launcher,ResultList}.qml`. check underlap, first/last, short and empty, flick, tap and keyboard selection. no stationary header blur or duplicate painting.
3. **D1 · [grid](./MATERIAL.md:106)** — `ControlCenter.qml`, `{Network,Bluetooth,Brightness,Battery}Module.qml`, `controls/{CardHeader,Accordion,MenuItem,Switch}.qml`. retain inline detail via existing accordions until E; keep all five modules usable. check 4→2 columns, 44px targets, pending/disabled state, mute and vertical flick across sliders.
4. **F1 · [materialize](./MATERIAL.md#materialize-vs-morph) on volume** (A) — `primitives/{GlassMotion,Frame,LiquidGlass}.qml`, `primitives/shaders/liquidglass.frag{,.qsb}`, `primitives/frame.test.ts`, `overlays/{OverlayHost,OsdVolume}.qml`. default progress 1 for other callers. check zero/half/full displacement, reverse, retrigger, delayed unload and handoff to controls. B alone edits the [shader list](../primitives/build-shaders.ts:27); regenerate only owned outputs.
5. **C1 · [receding rows](./MATERIAL.md#cards-that-recede)** (A + B) — `primitives/{stack.ts,stack.test.ts,build.ts,FrameLogic.js}`, `NotificationPopups.qml`. enable overflow, use B and keep the hanging body fixed. test transform endpoints, different heights, scrolling both ways and topmost hit. check [bundle freshness](../primitives/build.ts:5).
6. **C2 · grouped notices** (C1) — `Notification{Popups,Item}.qml`, `primitives/{stack.ts,stack.test.ts,FrameLogic.js}`. verify count, two peeks, expand, per-item actions, expiry offscreen, dismiss during insertion and last-exit unmap. **D2 can run in parallel.**
7. **D2 · [verticals](./CONTROLS.md#the-vertical-owns-behavior)** (D1; parallel with C, F1 and live backdrop). keep the existing grid usable throughout. one integration owner for `shell.qml`, registry index and vertical bundle; rebuild and test at each landing.
   - **D2a** — `verticals/{Registry.qml,wifi.ts,build.ts,Logic.js}`, `NetworkModule.qml`, `shell.qml`, `ControlCenter.qml`. first real Wi-Fi toggle and connect via registry + IPC. prove readback, denial, stale IDs, no duplicate poll across screens.
   - **D2b** (D2a) — one provider per landing, parallel by file: `{Bluetooth,Brightness,Battery,Sound}Module.qml` + corresponding `verticals/*.ts`; integration owner moves remaining tile paint to `controls/`, binds `ControlCenter.qml` and shares sink tracking. compare power modes, mute, disconnect and 3% floor.
   - **D2c** (D2a; parallel with D2b) — `verticals/{network,tailscale,syncthing}.ts`, `*StatusModule.qml`, `package.nix`. share NM, add status readers and wrapper dependencies. check unavailable vs off, no privileged writes; evaluate and build wrapper on Linux.
8. **E1 · [layout](./CONTROLS.md#place-it)** — **E1a** (parallel with D2) owns `controlcenter/{layout.json,layout.ts,grid.ts,build.ts,GridLogic.js}`. keep old entry until cutover. test invalid edits, repeated IDs, ordered packing, 4→2 columns and >5 shapes. expansion does not repack: the slot keeps its rect; the expanded card is a separate layer (E2c/F2) whose target rect `expandRect(source, preferred, panel)` the packer computes (outer edge + top kept, grows toward the center and down) and clamps.
   - **E1b** (E1a + D2 + E2a) — `ControlCenter.qml`, `controlcenter/{SlotLayout,Slot,Group}.qml`, `controls/{RoundToggle,Accordion,CardHeader}.qml`. switch to watched config + shared rows, initially inline. verify rename/recovery, [9](./refs/9-ios-control-center.jpg) → [10](./refs/10-ios-cc-connectivity.jpg), power-off inspection, back and scroll anchor.
   - **E1c** (E1b + B + C1) — `ControlCenter.qml`, `controlcenter/Band.qml`. consume scroll edges and stack math, don't edit them. verify short viewport, transformed hits, open gaps, stationary samples and unchanged scroll extent.
9. **E2 · [one detail and settings](./CONTROLS.md#launcher-and-settings)** — **E2a** (D2a; parallel with D2b/c and E1a) owns `controls/{Sections,MenuItem,VerticalFocus}.qml` and the focused pad-to-key adapter. exercise the same supplied Wi-Fi state in compact and grouped fixtures; verify no I/O, 44px targets and focus reveal.
   - **E2b** (D2 + E2a) — `settings/*.qml`, `NiriState.qml`, `shell.qml`, `../niri/settings.kdl`. one searchable window + `settings open`; parallel with E1b/c. **after live backdrop** wire the last include in `../niri/home.nix`. validate effective KDL, evaluate Linux, test cold/repeat open, move, blur, close and pad navigation.
   - **E2c** (E1c + E2b) — `ControlCenter.qml`, `controls/{Picker,RoundToggle,Slider,Switch}.qml`, `primitives/PickerGlass.qml`, `shell.qml`. route hold, chevron, keys and IPC to one bounded sibling. check settings handoff, no release write, vertical flick, sampling over gaps, no self-image, focus return.
   - **E2d** (E2c; serialize `launcher/Launcher.qml` with F3) — `launcher/{commands.ts,results.ts,LauncherLogic.js,Launcher.qml}`, `shell.qml`. project detail, page and operation actions. test `wifi`, `wifi settings`, `volume 80`, back, errors, existing tags/apps and unrelated steps. range verticals render their live slider inline at the top of their step (`brightness`, `volume`), `set to N%` rows kept below.
10. **F2 · [matched morphs](./MATERIAL.md#materialize-vs-morph)** (F1 + E2c) — `ControlCenter.qml`, `controlcenter/Group.qml`, `controls/Picker.qml`, `primitives/PickerGlass.qml`. consume F1 for reveal; interpolate one outline for expansion and every source → detail. parallel with E2d on a fixed picker API. check launcher and duplicate slots, reversal, reduced motion, single rim and fixed type at midpoint.
11. **F3 · remaining transient hosts** (F1 + B + C2; parallel with E/F2 except E2d) — `launcher/Launcher.qml`, `NotificationPopups.qml`. materialize on first reveal and reverse on final exit, not every keystroke or arrival. check rapid reopen, first character, mask release and bar seam. keep timeout black and never cycle [capture while mapped](../primitives/GlassBackdrop.qml:20).

### risks to measure

- [first frame: ~25–45ms in the probe](./RESEARCH.md:91), not a fixed 150ms wait. I THINK(?) the timeout will feel late. keep [exclusive keyboard focus](../launcher/Launcher.qml:209) and focus the enabled search field on map; hide with opacity, not `visible: false`. accept typing and escape, block invisible activation until reveal. test the first character over a game. don't crossfade from immediate black over a same-window capture: [it can photograph itself](./RESEARCH.md:88). if too slow, shorten the deadline and stay black on misses.
- [one OSD CPU sample](./RESEARCH.md:102) isn't a budget. I THINK(?) capture and layout dominate launcher open, five distance evaluations per field sample dominate control-center flicks, and animated bounds drive popup redraws. check bar texture memory and idle redraws over a game. if merging misses frames, switch that stack to individual frames sharing one frozen texture.
