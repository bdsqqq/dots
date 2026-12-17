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
- **backdrop: a snapshot, not live.** [OverlayHost](../overlays/OverlayHost.qml:40) maps fully transparent, captures one frame of the output with `ScreencopyView`, then reveals the OSD. live capture includes the panel itself (feedback loop), and niri can only black out a layer from capture, not hide it. a re-trigger while visible keeps the old frame; the next show takes a new one.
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
- snapshot mode: map transparent → `ScreencopyView` (`live: false`) → hidden `ShaderEffectSource` at `sourceSize`. size the provider in logical **output** units, offset by negative `outputOrigin`. account for right anchoring and [reserved bar space](../shell.qml:266); never stretch the entire desktop into a popup. explicitly track resize, inset and [scroll offsets](../primitives/LiquidGlass.qml:24).
- `revealed = mapped && (ready || timedOut)`. until then paint nothing and use an empty input region; afterwards restore the host's normal mask, not the shader bounds. at 150ms latch `texture: null` (opaque black) for this showing. discard late frames. unmap to release and reset; [don't cycle the source while mapped](./RESEARCH.md:96).
- **launcher and control center:** freeze once per open. search, expansion and scrolling move the glass, not the captured pixels. keep the control center [click-through outside its panel](../shell.qml:211).
- **notifications:** freeze once per burst. replace [always mapped](../NotificationPopups.qml:61) with map on first item, unmap after the [last exit](../NotificationPopups.qml:202); keep the server alive. arrivals during exit reuse the frame. accept stale scenery while text, actions and height change rather than capture the previous toast.
- **bar:** supply [swaybg's `/etc/wallpaper.jpg`, fill](../../niri/home.nix:275), centre-cropped per output. never start screencopy in this mode. reveal immediately over black, including on image failure. windows won't show through; neither will an old game frame. sampling only below the bar would lose the [undisplaced face](../primitives/shaders/liquidglass.frag:142) and require ongoing capture.

### one outline, one rim

- keep [Frame](../primitives/Frame.qml:57) painting singletons by default. for a stack, `grouped: true` suppresses only local glass paint. the host builds `LiquidGlass.shapes` from ordered `{rect, metrics}` pairs (modules expose `frame`); draw once behind content, bounded by their union plus spill, clipped at the viewport. no shaders per row. leave [FrameRegion](../primitives/FrameRegion.qml:1) out of glass.
- pack up to five shapes (the [five cards](../ControlCenter.qml:149)) as `count` and five named `rectN`/`radiiN` pairs in `std140`. bind each as [QML vector4d](../primitives/LiquidGlass.qml:23): local x/y/w/h and resolved TL/TR/BR/BL. unroll the fold; don't depend on QML list → uniform array conversion. skip empty shapes; fall back to individual paint on overflow, never drop a card.
- in [`mapAll`](../primitives/shaders/liquidglass.frag:82) fold [smooth minimum](./RESEARCH.md:72) over signed distances: `min(a,b) − max(k − |a−b|, 0)² / (4k)`. start `k = 24` logical px. midway across an 8px gap, `4 − 6 = −2` (connected); at 16px, `8 − 6 = 2` (clear). use that same field for normals, contact, shadow and rim. aim for a narrow waist, no line through the join.
- **launcher:** split the outer silhouette into two full-width rounded lobes meeting halfway through the [header/list gap](../launcher/Launcher.qml:237). don't union children with a filled enclosing rectangle: it hides the waist. use `panel.metrics` for both lobes (radius 24, net inset 8); pass `outer: panel.metrics` to field, back button and result highlights → radius 16. group the results viewport, not its scrolling delegates. keep the focus stroke and [44px targets](../launcher/ResultList.qml:23).
- **control center:** merge the five card outlines, not the screen-height container. remove duplicate card margins. carry `outer: card.metrics` through the [accordion clip](../controls/Accordion.qml:97); bleed only row paint by 8 with `margin: -8` → [radius 12](../primitives/frame.test.ts:43). pass `ink` through controls and labels, not a global theme change.
- **bezel:** keep [bar](../Bar.qml:28), [screen corners](../ScreenCorners.qml:28) and popups separate: different lifetimes, sources and input regions. keep the 32px bar square with only a bottom rim; leave corner cutouts black. shade the popup as one animated body with [reverse arcs](../NotificationPopups.qml:107) (corner square minus quarter disk), rim only on exposed edges. use the actual bar inset, not [30](../NotificationPopups.qml:12). remove only the [notification blur/0.95 opacity rule](../../niri/home.nix:54); no replacement rule or client blur.

### device slices

for each: [lint changed QML](../justfile:20), regenerate changed shaders and run [build-shaders.ts --check](../primitives/build-shaders.ts:15). on lgo-z2e take before/after screenshots over high-contrast text and stripes in both modes, including forced fallback. compare idle and moving frame times, GPU load and shell CPU against the previous slice.

1. **backdrop + launcher** — `overlays/OverlayHost.qml`, `primitives/{GlassBackdrop,Frame,LiquidGlass}.qml`, `primitives/shaders/liquidglass.frag{,.qsb}`, `design/Tokens.qml`, `launcher/{Launcher,ResultList}.qml`. run [frame](../primitives/frame.test.ts:4) and [launcher](../launcher/launcher.test.ts:1) tests; add 24→16 and join-distance cases. capture search, back, empty, last row and OSD retrigger. test immediate typing, escape, outside tap, timeout and rapid reopen. rollback: restore opaque launcher and OSD-local capture with its single-shape shader.
2. **control center** — `ControlCenter.qml`, `{Network,Bluetooth,Brightness,Battery}Module.qml`, `controls/*.qml`. run frame tests; capture five cards, mid-expansion and scrolled battery. check clipped necks, hover, switch, drag and clicks outside. rollback: restore solid cards and row paint.
3. **bar** — `Bar.qml`, `primitives/GlassBackdrop.qml`, `primitives/LiquidGlass.qml` and shader. test crop at two aspect ratios and missing image. capture normal and fullscreen, toggle twice; check [exclusive zone](../Bar.qml:38), corner alignment, buttons and zero captures. rollback: restore black fill.
4. **notifications** — `NotificationPopups.qml`, `NotificationItem.qml`, `shell.qml`, `primitives/LiquidGlass.qml`, shader and `../niri/home.nix`. test one, stacked, mid-dismiss, empty and next burst; verify actions, expiry, fresh snapshot and empty mask. [evaluate lgo-z2e](../../../AGENTS.md:54) and [build affected home activation](../../../AGENTS.md:84) on Linux; verify the live rule after authorized activation. rollback: restore bezel paint, mapping and rule together.

### risks to measure

- [first frame: ~25–45ms in the probe](./RESEARCH.md:91), not a fixed 150ms wait. I THINK(?) the timeout will feel late. keep [exclusive keyboard focus](../launcher/Launcher.qml:209) and focus the enabled search field on map; hide with opacity, not `visible: false`. accept typing and escape, block invisible activation until reveal. test the first character over a game. don't crossfade from immediate black over a same-window capture: [it can photograph itself](./RESEARCH.md:88). if too slow, shorten the deadline and stay black on misses.
- [one OSD CPU sample](./RESEARCH.md:102) isn't a budget. I THINK(?) capture and layout dominate launcher open, five distance evaluations per field sample dominate control-center flicks, and animated bounds drive popup redraws. check bar texture memory and idle redraws over a game. if merging misses frames, switch that stack to individual frames sharing one frozen texture.
