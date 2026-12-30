# one rule for stretching the material

how anything in the shell or in niri gives when a finger pulls it past its rest. a design, not built. the owner's words are in the anchor this was written from: sizes are explicit only at rest, friction grows X% for each % stretched, never impossible, two fingers can staircase, one rule for all of it.

## bluf

- **the rule:** `stretch = L · ln(1 + k·d/L) / k`, `k = 100·ln(1 + X)`. `d` is the finger's travel, `L` the thing's size at rest, `X` the one parameter, 6% by eye and unproven.
- it is his sentence read as compounding: friction, the finger px one more px of stretch costs, is `(1 + X)^(percent stretched)`. it starts at exactly 1, so the thing leaves from under the finger, and it has no ceiling.
- **the catch:** one X cannot give both today's lights and today's panels. a light gives about half its size today, a panel 5%. under one ratio the big plates get several times looser, or the lights several times stiffer. [question 1](#questions-for-the-owner).
- try it: `/tmp/material/demo.html`, a slider for X and a toggle to today's curves.

## the rule

with `u = d / L` (travel in rest sizes) and `s = stretch / L` (the stretch ratio):

| | forward | inverse | friction `du/ds` |
| --- | --- | --- | --- |
| **compounding (chosen)** | `s = ln(1 + k·u) / k` | `u = (e^(k·s) − 1) / k` | `(1 + X)^(100·s)` |
| linear growth | `s = (√(1 + 2a·u) − 1) / a`, `a = 100·X` | `u = s + a·s²/2` | `1 + a·s` |
| Apple's scroll view | `s = c·u / (1 + c·u)`, `c = .55` | `u = s / (c·(1 − s))` | `1 / (c·(1 − s)²)` |

px of stretch for a finger that travelled 50 / 150 / 400 / 1200 px, at X = 6% (`k` = 5.827):

| rest size | compounding | linear | Apple |
| --- | --- | --- | --- |
| 40 light | 15 / 21 / 28 / 35 | 20 / 39 / 67 / 120 | 16 / 27 / 34 / 38 |
| 102 blob | 24 / 40 / 56 / 74 | 28 / 56 / 101 / 186 | 22 / 46 / 70 / 88 |
| 352 panel | 36 / 75 / 123 / 184 | 38 / 86 / 166 / 321 | 26 / 67 / 135 / 230 |
| 800 list | 43 / 101 / 187 / 313 | 43 / 107 / 219 / 448 | 27 / 75 / 173 / 362 |

why compounding:

- **his words.** "increases X% for each %" is a percentage of what it already is. linear is the other honest reading, but it lets a 40px light reach three times its size, and he asked for the lights to stretch less.
- **easy to start.** friction 1 at rest. Apple's starts at 1.8: the content is never under the finger.
- **never impossible.** no ceiling. Apple's stops short of one rest size, a wall however far.
- **even stairs.** far out, each doubling of travel adds the same `ln 2 / k`, 12% of the rest size at 6%. a staircase climbs in equal steps that cost twice as much each.

what Apple does, as far as it is published: [803](https://developer.apple.com/videos/play/wwdc2018/803/?time=1021) describes rubber-banding and gives no formula. `(1 − 1/(x·c/d + 1))·d` with c = .55 and d the view's size comes from disassembly and measurement ([Lobanov](https://medium.com/@esskeetit/how-uiscrollview-works-e418adc47060)), not from Apple; WebKit's AppKit path takes the same three arguments ([NSScrollViewSPI.h](https://github.com/WebKit/WebKit/blob/cbf637d4287640c52d5fe39a5dca9deabff6519d/Source/WebCore/PAL/pal/spi/mac/NSScrollViewSPI.h#L47-L50)). so resistance does scale with the view, and it has a limit. sheets use a fixed extent of about 100pt instead of their size, I THINK(?), from one disassembly. a multi-finger pan follows [the centre of its touches](https://developer.apple.com/documentation/uikit/handling-pan-gestures); that a second finger never jumps the content and can staircase is I THINK(?), nobody ran it on a device.

### catching and staircasing

the state of a stretch is `s`, what is drawn. the finger's travel is derived from it, never stored across a gap.

- **catch:** a finger landing on something stretched, held or springing home, starts from `u = inverse(s)`. no jump, and the spring's velocity is dropped.
- **second finger:** landing changes nothing. each frame the fingers that moved pull by their mean, the still ones hold. lifting one changes nothing; lifting the last lets go.
- today a second finger cancels every shell pull ([`swipeDown`](../primitives/fluid.ts:140)) and a pulled light in niri (`src/input/window_controls.rs:983`). that goes, for stretches only. release still always returns, so nothing strands.

## the shape follows the ratio

a widget draws from `s` and its rest size. no px of its own.

- **liquid** (lights, beads, drops): the same amount of it. along the pull it is `1 + s` long, across it `1 / √(1 + s)` thick. its tail stays where it was held: the bezel for a bead, its seat for a light.
- **a bead on the bezel** meets it through a fillet of a quarter of its size each side. past the fillets its sides are straight, so it never necks and never flat-tops. it is a dome, then a column.
- **plates with content** (panels, cards, lists) don't deform their content. a plate held by the bezel grows by `s·L` on its free side and leaves no gap; a free one moves by `s·L`. the expansion card's lean is already this: [4% longer at its 16px reach](../controlcenter/goo.ts:114), on a 388px card, 4.1%.
- colour, glare and radii are [MATERIAL.md](./MATERIAL.md)'s, unchanged.

## where it applies

**stretching** is pulling a thing past where it rests or past the end of its travel. the rule, always.

**carrying** is moving a thing along travel it is meant to have: a panel opening, the launcher's drop coming out, a window being moved, a pinch between two rects. 1:1, as today. where the travel ends, stretching begins, with `d` counted from that end.

**thresholds read the finger, not the shape.** the overview's pull fires at [54px of finger depth](../primitives/navigation.ts:18), the card commits at 96px, a tiled window pops out at 256px. they stay in finger px: a human measure, and retuning X must not move what it takes to act.

**not the material:** slop, hold times, touch targets, the 8px strip. springs home are [FLUID.md](./FLUID.md)'s.

## surfaces

"today → proposed" is px for a finger at 50 and 150px unless said. niri paths are in the patched tree.

| surface | rest size `L` | today | proposed | will he feel it |
| --- | --- | --- | --- | --- |
| edge bead: left, right, bottom | 102, its diameter | 1:1, [wall at 48](../primitives/NavigationBlob.qml:170) | rule from the bezel: 24 / 40, 56 at 400 | yes. never further out than today below 250px of finger; [question 2](#questions-for-the-owner) |
| window lights (niri) | 40 | `20/(d+20)`: 14 / 18, wall at 20 (`src/input/window_controls.rs:889`); 48 in the patch as committed | 15 / 21, 28 at 400 | barely by distance. no wall, staircase |
| notification center past home | 352, its width | [two stages](../primitives/center.ts:87): 13 / 19, wall at 25 | 36 / 75 | yes, 3–4× looser |
| control center past home | its height, up to ~780 | same, wall at 28 | 42 / 101 | yes, more so |
| expansion card | 388 wide, its own height | [16px band](../primitives/SlideDrag.qml:76): 12 / 14, wall at 16 | 37 / 79 | yes |
| lists, all five | the viewport's length | `StopAtBounds`, [nothing](../NotificationCenter.qml:559) | a 300 list: 35 / 70 | yes, new |
| launcher x, and its hang after the tear | 460 | [60px band](../launcher/Launcher.qml:134): 19 / 35; hang at most 72 | unchanged until he has seen it | no |
| slider knob, login glass | — | already ratios of their size | unchanged | no |
| column strip past its end (niri) | 1280, the view | c .35, 44px limit: 13 / 24 ([niri-touch-swipe.patch](../../niri/niri-touch-swipe.patch):892) | 45 / 114 | yes, 4–5× looser |
| workspace past the last (niri) | 800 | c .5, 40px limit: 15 / 26 (`src/layout/monitor.rs:39`) | 43 / 100 | yes |
| overview gesture past open (niri) | 300, its own travel | 15px limit (`src/layout/mod.rs:109`) | 35 / 70 of travel | yes |
| five-finger carry with nowhere to go | the view | 44px limit ([niri-touch-hand.patch](../../niri/niri-touch-hand.patch):1046) | as the column strip | yes |
| tiled window before it pops out | the window | a banded factor, ~85px at the 256px pop (`src/layout/mod.rs:4111`) | rule on the window's size, pop still at 256 | hardly |
| panels opening, the drop, moved and thrown windows, pinch and spread | — | carried | carried | no |

## keeping TypeScript and Rust equal

no build dependency. one table of vectors, two readers.

- `primitives/material.vectors.json`: rows of `[X, u, s]`, six decimals. for X = .06: `[.05, .043880] [.25, .154255] [1, .329656] [5, .584475] [30, .887160]`, and the same again at X = .03 and .12.
- `primitives/material.ts` exports `stretch(d, L, X)`, `unstretch(y, L, X)`, `friction(s, X)` and `materialX`. `material.test.ts` checks every row both ways to 1e-6 and that the inverse round-trips.
- niri: `src/rubber_band.rs` gains `Material { x }` with `stretch` and `unstretch`, and a `#[cfg(test)]` that `include_str!`s the same file, copied in by `postPatch` in [default.nix](../../niri/default.nix). the package runs its tests in the build, I THINK(?): `doCheck` evaluates true, the tests were not seen running.
- X lives once per language. changing it means two edits and one new row; either side's test fails until both match.

## slices

each ships alone. shell slices go live on a reload, niri slices need a logout. every shell slice: the unit tests and `just lint` of [AGENTS.md](../AGENTS.md), then his finger.

0. **the rule, unused** — `primitives/{material.ts,material.test.ts,material.vectors.json,build.ts,FrameLogic.js}`. risk: none, nothing calls it. check: the vectors pass; the bundle is fresh.
1. **edge beads** — `primitives/{navigation.ts,NavigationBlob.qml}`, `Navigation.qml`, `tests/edge-qt/tst_navigation.qml`. `navReach` goes; depth through `stretch` on the bead's diameter; `navNeck`'s 15 / 26 / 22 become ratios; a second finger no longer cancels. risks: a bead with a glyph sits shallower and leans on `navSeat` to show it; the action still fires at the same finger depth while the bead looks less pulled. check: tst_navigation with the new depths; `fluid active` is 0 two seconds after.
2. **window lights** (niri) — `niri-window-controls.patch`, which is on another worktree, plus `src/rubber_band.rs` and the `postPatch` copy. `pull` through `stretch` on 40, the shape from `s` instead of `/40`, a second finger continues. risk: the light's spring is underdamped and passes its goal. check: a unit test on the vectors; the patched niri builds; one pull on the device.
3. **two fingers and plates past home** — `primitives/{fluid.ts,Slide.qml,SlideDrag.qml,EdgePull.qml,center.ts}`, `NotificationCenter.qml`, `ControlCenter.qml`, `controlcenter/{goo.ts,ExpansionLayer.qml}`. `slideOffset`'s 32, `dragPosition`'s .3 and `gooReach` go. risks: the looseness of question 1; a card past its old 16px clamp needs its clip to grow with it. check: `center.test.ts` catches at any stretch without a jump; an edge-qt case walks two touch points.
4. **lists** — the five Flickables. overshoot drawn through `stretch`, layout extent unchanged, as [FLUID.md](./FLUID.md#per-surface) planned. risk: Flickable's own overshoot fights it; `StopAtBounds` may have to stay with the offset drawn by hand. check: one list in edge-qt.
5. **niri strips** — `niri-touch-swipe.patch`, `niri-touch-hand.patch`, and upstream's workspace and overview bands. catches go through `unstretch`, which also fixes the workspace and overview jumping inward when caught past an end (read from the code, not run). risk: release velocity is scaled by the band's derivative; that needs `1 / friction`. check: the existing `touch_overview` stretch test, with bounds from the rule.
6. **launcher** — only after he has compared it on the device. `launcher/{droplet.ts,Launcher.qml}`.

## questions for the owner

1. **big plates.** under one ratio a panel pulled past home gives 75px where it gives 19 today, and the column strip 114 where it gives 24. accept that, raise X until the lights feel stiff, or say that a plate held by the bezel has a smaller rest size than its width?
2. **the bead's start.** friction from the bezel, so it lags the finger from the first px and is never looser than today? or carried 1:1 for a part of its size first, as today, and stretched after? the demo has both, and today's 48px.
3. **X.** 6% was picked by eye on a desktop. the slider goes from 1 to 15.
