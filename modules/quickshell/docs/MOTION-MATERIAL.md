# one rule for stretching the material

how anything in the shell or in niri gives when a finger pulls it past its rest. beads and lights are being built from it; the rest is a design. the owner's words are in the anchor this was written from: sizes explicit only at rest, friction grows X% for each % stretched, never impossible, two fingers staircase, one rule for all of it, Apple's approach as the guide, and the rule wins over any earlier feel.

## bluf

- **the rule:** `stretch = S · ln(1 + k·d/S) / k`, `k = 100·ln(1 + X)`, `X` = 6%. `d` is the finger's travel. `S = min(L, reach)`: `L` the thing's length at rest along the pull, `reach` = 200px.
- **the curve is the one he approved**: friction, the finger px one more px of stretch costs, is `(1 + X)^(percent of S stretched)`. it starts at exactly 1 and has no ceiling.
- **the size is Apple's**: a thing loosens with its size only up to a fixed length. so a light and a bead are as in the demo he tried, and every big plate gives the same 31 / 58 / 87px for 50 / 150 / 400px of finger.
- no caps, carries or constants per widget. a surface passes `L` and nothing else.
- try it: `/tmp/material/demo2.html`, "what you felt" against "apple-guided".

## the rule

with `u = d / S` and `s = stretch / S`:

| | forward | inverse | friction `du/ds` | far out |
| --- | --- | --- | --- | --- |
| **ours** | `s = ln(1 + k·u) / k` | `u = (e^(k·s) − 1) / k` | `(1 + X)^(100·s)` | each doubling of travel adds `ln 2 / k`, 12% of S, forever |
| Apple's | `s = c·u / (1 + c·u)`, `c = .55` | `u = s / (c·(1 − s))` | `1 / (c·(1 − s)²)` | approaches S, never reaches it |

why ours and not Apple's curve as it is:

- **easy to start.** friction 1 at rest; Apple's starts at 1.8, so nothing is ever under the finger.
- **staircasing always gains.** at S = 200 a doubling adds 24px however far out; a light, 5px. Apple's 40px light has given 34 of its 40 by 400px of finger and visibly stops.
- **close to what he felt, and to Apple.** at S = 200: ours 31 / 58 / 87, Apple's 24 / 58 / 105. they cross at 150px of finger.

### which size: one principle

`L` is the thing's own length at rest along the pull: a light's and a bead's diameter, a panel's width or height, a list's viewport. the rule counts at most `reach` of it.

that is what Apple does, from disassembly, not from Apple:

- a scroll view uses [its whole bounds](https://github.com/TelegramMessenger/Telegram-iOS/blob/master/submodules/TelegramUI/Components/CoreList/docs/plans/2026-05-22-uikit-scrollview-physics-analysis.md), c .55 for touch.
- a sheet uses [a quarter of its height, at most 200pt down, at most 100pt up](https://github.com/NEORUAA/Glasmio/blob/main/docs/ios-sheet-motion.md), tracked 1:1 between detents. a measured ["about 110"](https://github.com/software-mansion/react-native-bottom-sheet/pull/141) is unexplained.
- Control Center past open: [184pt](https://github.com/EthanArbuckle/iPhone18-3_26.1_23B85_Restore/blob/90aa0cfe59d9682b4265e1354c8b19ec3c7823ab/System/Library/PrivateFrameworks/ControlCenterUI.framework/ControlCenterUI/CCUIInvokeSettings.mm#L60). the lock screen: [93pt](https://github.com/EthanArbuckle/iPhone18-3_26.1_23B85_Restore/blob/90aa0cfe59d9682b4265e1354c8b19ec3c7823ab/System/Library/PrivateFrameworks/CoverSheet.framework/CoverSheet/CSLockScreenSettings.mm#L108).
- small controls scale with themselves: a 28pt switch [12pt](https://github.com/meta/astryx/blob/main/packages/core/src/motion/uikit/switch.ts), the tab bar's lens [10.5pt](https://github.com/meta/astryx/blob/main/packages/lab/src/TabBar/uikitTabBar.ts).
- the home gesture [carries the card 1:1](https://github.com/EthanArbuckle/iPhone18-3_26.1_23B85_Restore/blob/90aa0cfe59d9682b4265e1354c8b19ec3c7823ab/System/Library/PrivateFrameworks/SpringBoard.framework/SpringBoard/SBHomeGestureSwitcherModifier.mm#L842) and bands only where its travel ends.
- Apple publishes none of it: [803](https://developer.apple.com/videos/play/wwdc2018/803/?time=1021) describes rubber-banding without a formula.

so: small things by their size, big plates by a fixed 100–200pt. `reach` is that length, 200px, 30mm on this panel and I THINK(?) about what 200pt is on an iPhone. it is a measure of the hand, like slop, and lives once in the module.

where this leaves Apple: a scroll view is the one surface that keeps its whole size. ours don't, so an 800px list is stiffer far out than iOS's (87px at 400 against 173). one principle was worth more than that exception.

### catching and staircasing

the state of a stretch is what is drawn. the finger's travel is derived from it, never stored across a gap.

- **catch:** a finger landing on something stretched, held or springing home, starts from `unstretch` of it. no jump, and the spring's velocity is dropped.
- **second finger:** landing changes nothing. each frame the fingers that moved pull by their mean, the still ones hold. lifting one changes nothing; lifting the last lets go.
- today a second finger cancels every shell pull ([`swipeDown`](../primitives/fluid.ts:140)). that goes, for stretches only. release still always returns, so nothing strands.

## the shape follows the ratio

a widget draws from `s` and its rest size. no px of its own.

- **liquid** (lights, beads, drops): the same amount of it. along the pull it is `1 + s` long, across it `1 / √(1 + s)` thick. its tail stays where it was held: the bezel for a bead, its seat for a light.
- **a bead on the bezel** meets it through a fillet of a quarter of its size each side. past the fillets its sides are straight, so it never necks and never flat-tops.
- **plates with content** (panels, cards, lists) don't deform their content. a plate held by the bezel grows on its free side and leaves no gap; a free one moves. the expansion card [leans by ratios](../controlcenter/goo.ts:114) already.
- colour, glare and radii are [MATERIAL.md](./MATERIAL.md)'s, unchanged.

## where it applies

**stretching** is pulling a thing past where it rests or past the end of its travel. the rule, always, from the first px. a bead has no travel, so it has no carry.

**carrying** is moving a thing along travel it is meant to have: a panel opening, the launcher's drop coming out, a window being moved, a pinch between two rects. 1:1, as today. where the travel ends, stretching begins, with `d` counted from that end.

**thresholds read the finger, not the shape.** the overview's pull fires at [54px of finger depth](../primitives/navigation.ts:18), the card commits at 96px, a tiled window pops out at 256px. they stay in finger px: a human measure.

**not the material:** slop, hold times, touch targets, the 8px strip. springs home are [FLUID.md](./FLUID.md)'s.

## surfaces

px for a finger at 50 / 150 / 400. "plate" is any S = 200: 31 / 58 / 87. niri paths are in the patched tree.

| surface | `L` | today | demo he felt | final | against the demo |
| --- | --- | --- | --- | --- | --- |
| window lights (niri) | 40 | 14 / 18 / 19, wall at 20 | 15 / 21 / 28 | 15 / 21 / 28 | same |
| edge bead: left, right, bottom | 102 | 1:1, [wall at 48](../primitives/NavigationBlob.qml:170) | 24 / 40 / 56 | 24 / 40 / 56 | same |
| notification center past home | 352 wide | [13 / 19 / 22](../primitives/center.ts:87), wall at 25 | 36 / 75 / 123 | plate | stiffer |
| list past its end | 300 viewport | [nothing](../NotificationCenter.qml:559) | 35 / 70 / 112 | plate | stiffer |
| control center past home | ~780 tall | as the center, wall at 28 | 42 / 101 / 185 | plate | half |
| expansion card | 388 wide | [12 / 14 / 15](../primitives/SlideDrag.qml:76), wall at 16 | not in it | plate | — |
| launcher: x, and its hang after the tear | 460 wide, 480 tall | was 19 / 35 / 47, wall at 60; hang at most 72 | on a page of its own | plate | — |
| column strip past its end (niri) | 1280 | 13 / 24 / 33 ([niri-touch-swipe.patch](../../niri/niri-touch-swipe.patch):892) | not in it | plate | — |
| workspace past the last, five-finger carry with nowhere to go (niri) | 800, 1280 | 15 / 26 / 33 (`src/layout/monitor.rs:39`) | not in it | plate | — |
| overview gesture past open (niri) | 300 of travel | 9 / 13 / 14 (`src/layout/mod.rs:109`) | not in it | plate | — |
| tiled window before it pops out | the window | ~85px at the 256px pop (`src/layout/mod.rs:4111`) | not in it | plate, pop still at 256 | — |
| slider knob, login glass | — | ratios of their size already | — | unchanged | — |
| panels opening, the drop, moved windows, pinch and spread | — | carried | — | carried | — |

against today everything but the bead gives more, up to 6× at 400px; the bead gives less up to 250px of finger and more after.

## keeping TypeScript and Rust equal

no build dependency. one table of vectors, two readers.

- `primitives/material.ts`: `materialX = 0.06`, `materialReach = 200`, `stretchOf(d, L)` (`stretch` is taken: the knob's, in the same bundle) and `unstretch(y, L)` in px, `friction(s)`. the `min(L, reach)` is inside the first two, so no caller can skip it. niri's `src/material.rs` is the same three, in fractions of the size it is given.
- vectors, `[d, L, px]`, both sides to 1e-4 and back through the inverse: `[2, 40, 1.7552] [50, 40, 14.5139] [400, 40, 28.0224] [150, 102, 39.5356] [1200, 102, 74.2576] [50, 200, 30.8510] [150, 352, 57.6932] [400, 1280, 87.1118] [6000, 1280, 177.4320]`.
- "the same fraction at any size" holds only up to `reach`: a test of it stops at 200.
- shell: `primitives/material.vectors.json`, read by `material.test.ts`. niri: the same rows in a `#[cfg(test)]`; sharing the file through `postPatch` in [default.nix](../../niri/default.nix) is optional. niri's tests run in the build, I THINK(?): `doCheck` evaluates true.

## slices

each ships alone. shell slices go live on a reload, niri slices need a logout. every shell slice: the unit tests and `just lint` of [AGENTS.md](../AGENTS.md), then his finger.

0. **the rule** — `primitives/{material.ts,material.test.ts,material.vectors.json,build.ts,FrameLogic.js}`. check: the vectors pass; the bundle is fresh.
1. **edge beads** — `primitives/{navigation.ts,NavigationBlob.qml}`, `Navigation.qml`, `tests/edge-qt/tst_navigation.qml`. `navReach` and `beadCarry` go; depth is `stretchOf(travel, diameter)`; `navNeck`'s 15 / 26 / 22 become ratios; a second finger continues. risks: a bead with a glyph sits shallower and leans on `navSeat`; the action fires at the same finger depth while the bead looks less pulled. check: tst_navigation with the new depths; `fluid active` is 0 two seconds after.
2. **window lights** (niri) — `src/{material.rs,input/window_controls.rs}` in the lights patch. `stretch(distance, 40)`, the shape from `s`, a second finger continues. risk: the light's spring is underdamped and passes its goal. check: the vectors; the patched niri builds; one pull on the device.
3. **two fingers and plates past home** — `primitives/{fluid.ts,Slide.qml,SlideDrag.qml,EdgePull.qml,center.ts}`, `NotificationCenter.qml`, `ControlCenter.qml`, `controlcenter/{goo.ts,ExpansionLayer.qml}`. `slideOffset`'s 32, `dragPosition`'s .3 and `gooReach` go. risk: a card past its old 16px clamp needs its clip to grow. check: `center.test.ts` catches at any stretch without a jump; an edge-qt case walks two touch points.
4. **lists** — the five Flickables. overshoot drawn through `stretch`, layout extent unchanged. risk: Flickable's own overshoot fights it; `StopAtBounds` may stay with the offset drawn by hand. check: one list in edge-qt.
5. **niri strips** — `niri-touch-swipe.patch`, `niri-touch-hand.patch`, upstream's workspace and overview bands. catches go through the inverse, which also stops the workspace and overview jumping inward when caught past an end (read from the code, not run). risk: release velocity is scaled by the band's derivative; that becomes `1 / friction`. check: the existing `touch_overview` stretch test.
6. **launcher** — x and the hang through the rule, tried side by side with the old one before it shipped. carried 1:1 to where it tears off at 100px, stretched from there. a second finger still ends the pull. check: tst_droplet "past where it tears off".

## decided, and what is left for his hand

- **big plates** (was question 1): they count for 200px of themselves, as Apple's sheets and Control Center do.
- **the bead's start** (was question 2): friction from the bezel, no carry. it is what the demo he approved did, and a bead has no travel to be carried along.
- **left for him:** X = 6% and reach = 200px, by feel on the device. both live once per language.
