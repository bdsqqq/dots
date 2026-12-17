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

1. **volume only** — `design/Tokens.qml`, `primitives/{Frame,FrameMetrics,FrameRegion}.qml`, `overlays/{OverlayHost,OsdVolume}.qml`, `controls/Slider.qml`, `primitives/{T,tst_frame}.qml`. test root, size cap, scoped dark ink and null region on unload. capture [volume.showOsd](../shell.qml:188), muted and dragging; check corners, outside clicks and [timeout](../shell.qml:28). rollback: restore OSD `Surface` and detach host blur.
2. **launcher nesting** — `launcher/{Launcher,ResultList}.qml`, frame and its test. test 15/16 cutoff, floor, force, bordered covers, start/end masks and three levels. run [launcher.test.ts](../launcher/launcher.test.ts:1) with `node --experimental-strip-types --test`. capture search, back step and last selection; test focus, scrolling and outside tap. rollback: restore launcher margins and rectangles.
3. **control center** — `ControlCenter.qml`, `{Network,Bluetooth,Brightness,Battery}Module.qml`, `controls/{Accordion,MenuItem,CardHeader,Button,Switch}.qml`, `primitives/FrameRegion.qml`, frame test. test 16/8/12 row geometry and clipped union. capture expanded sound and scrolled battery; check light-mode ink, hover, selection, switch and drag. rollback: restore solid cards and previous row backgrounds; detach union.
4. **bezel** — `Bar.qml`, `NotificationPopups.qml`, `NotificationItem.qml`, `primitives/FrameRegion.qml`, `../niri/home.nix`. test square-minus-disk joins; [evaluate lgo-z2e and build affected home activation](../../../AGENTS.md:71) before authorized rollout. capture fullscreen bar, stacked, dismissing and empty notifications; verify no blur outside joins or changed click targets. rollback: restore black fills and original layer rule together.
5. **optional join** — `ControlCenter.qml`, `primitives/GlassJoin.qml`. compare off/on shots at rest, mid-expansion and while scrolling two cards. reject double rims, blurred text or missed frames. rollback: disable the join; keep independent frame paint and regions.

## risks and open questions

- I THINK(?) moving nested items may need explicit window-coordinate bindings for blur. verify during a flick, not just after it stops; [the device probe](./RESEARCH.md:44) covered a rounded panel only.
- I THINK(?) the proposed tint and muted ink need tuning over bright wallpaper. check disabled controls too. if the [threshold approach](./RESEARCH.md:72) can't draw a stable rim within the device's frame budget, stop at slice 4.
