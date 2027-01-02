# surfaces that follow the finger

**proposal.** builds on [DESIGN](./DESIGN.md), [MATERIAL](./MATERIAL.md) and [CONTROLS](./CONTROLS.md); numbers are starting values in logical px unless attributed.

## bluf

- one spring integrator for everything that moves: the existing [springStep](../primitives/knob.ts:26) behind a new `Fluid.qml`, described by Apple's **response + damping**, never a duration. it carries velocity through every retarget and stops its frame callback when settled.
- every surface exposes one `position` that is either **held by a finger** or **sprung to a target**. what no finger carries [stays close by](#opened-and-closed-without-a-finger).
- the finger reaches the shell through 8px touch strips that sit in niri's [8px outer gap](../../niri/home.nix:360), so they cover no window pixel. lisgd stays as the fallback and as the only path over fullscreen games.
- the top-centre pull is a black droplet bleeding from the bezel; past 100px it detaches and grows into the launcher where it is, in the same glass.
- first slice is no new input at all: springs, press squish and momentum on what already exists.

## today

- lisgd fires every gesture [on release](../../niri/home.nix:273) (`,R,`); the shell only hears "toggle".
- the launcher and control center map with [`visible: isOpen`](../launcher/Launcher.qml:280) ([same](../ControlCenter.qml:326)) and no progress at all. the notification center has [a spring progress](../NotificationCenter.qml:104) plus a separate [`dragDx` with a 180ms Behavior](../NotificationCenter.qml:214), so a release loses its velocity.
- one spring exists: [GlassMotion](../primitives/GlassMotion.qml) (ω 22, ζ 1, bool target) and the [goo morph](../controlcenter/goo.ts:19). presses are [fixed-duration scale Behaviors](../controls/Button.qml:82) ([toggle](../controls/RoundToggle.qml:79)). all three lists [stop at bounds](../ControlCenter.qml:444).

## what we take from Apple

| principle | source | here |
| --- | --- | --- |
| respond instantly to every touch, taps included | [803 5:33](https://developer.apple.com/videos/play/wwdc2018/803/?time=333) | press reacts on touch-down, not on release; a surface maps on the first strip sample |
| any motion can be redirected mid-flight | [803 7:06](https://developer.apple.com/videos/play/wwdc2018/803/?time=426) | no animation locks input; grabbing a moving surface takes it over where it is |
| the release target is the projected position, not the current one | [803 15:30](https://developer.apple.com/videos/play/wwdc2018/803/?time=930) | `project`, below. a short fast flick opens; a long slow drag that reverses closes |
| boundaries resist softly instead of stopping | [803 17:01](https://developer.apple.com/videos/play/wwdc2018/803/?time=1021) | [one rule](./MOTION-MATERIAL.md), past every rest position and list end; `rubberband`, below, in the launcher's release |
| two parameters, duration (response) and bounce; a retarget keeps the velocity it had | [10158](https://developer.apple.com/videos/play/wwdc2023/10158/) | `spring(response, bounce)`; bounce 0 for surfaces, a little for release and press |
| interactive glass reacts "by scaling, bouncing, and shimmering" | [323 19:31](https://developer.apple.com/videos/play/wwdc2025/323/?time=1171) | press squish, release overshoot, a glare that follows the touch point |
| shapes in one container blend and morph; a toggled shape is "re-absorbed" | [323 19:51](https://developer.apple.com/videos/play/wwdc2025/323/?time=1191), [20:35](https://developer.apple.com/videos/play/wwdc2025/323/?time=1235) | droplet ↔ bezel and droplet → field are one smooth-min field, like the [expansion](../controlcenter/goo.ts:79) |
| "a black droplet oozed down and followed my finger" | [engadget](https://www.engadget.com/2190638/siri-ai-first-look-how-apples-rebuilt-ai-powered-assistant-behaves-across-iphone-ipad-and-mac) | the droplet spec |
| motion is optional | [HIG motion](https://developer.apple.com/design/human-interface-guidelines/motion#Best-practices) | reduced motion: springs snap, tracking stays 1:1, no squish or droplet neck |

the formulas below are I THINK(?) the ones Apple shows (803's `project` slide, 10158's conversion slide) and UIScrollView's rubber band; I did not re-read the slides. the tests pin our numbers either way.

## contracts

### `primitives/fluid.ts` (pure, bundled into FrameLogic.js, `fluid.test.ts`)

```ts
type Spring = { readonly x: number; readonly v: number }            // knob.ts, unchanged
type Tuning = { readonly omega: number; readonly zeta: number }
/** Apple's two parameters: omega = 2π / response, zeta = 1 − bounce. */
function spring(response: number, bounce?: number): Tuning
/** where a release at `velocity` (units/s) comes to rest: v · d / (1000 · (1 − d)), d = 0.998 → 0.499 · v. */
function project(velocity: number, deceleration?: number): number
/** displayed overshoot for a raw one of `over` past a bound: (1 − 1 / (over · c / dim + 1)) · dim, c = 0.55. */
function rubberband(over: number, dim: number, c?: number): number
/** raw position → displayed: identity inside [lo, hi], rubberband outside. */
function resist(x: number, lo: number, hi: number, dim: number): number
/** open or closed, from position 0..1 and velocity in 1/s: position + project(velocity) ≥ openFrom, .5 by default. */
function snapTarget(position: number, velocity: number, openFrom?: number): 0 | 1
/** velocity over the last 80ms of samples; knob.ts releaseVelocity, in units/s. */
function flick(samples: readonly Sample[], releaseT: number): number
```

named tunings, in [Tokens.qml](../design/Tokens.qml) so they're tuned live: `surface` (.35, 0), `release` (.40, .15), `press` (.25, .30), `droplet` (.45, .30), `track` (.10, 0). the existing `gooSpring` (.46, .32) and materialize (ω 22) stay.

### `primitives/Fluid.qml` (the only FrameAnimation owner for motion)

- `position` (unclamped), `velocity`, `progress` (clamped 0..1), `target`, `tuning`, `held`, `settled`.
- `to(target)` springs from the current position **and velocity**. `grab()` holds it where it is; `drag(position, raw)` (each names its gesture, and only the one that grabbed last still counts) sets it 1:1 and feeds the velocity estimate, from `raw` when the display leaves out the recogniser's threshold; `release(velocity?)` picks the target (caller-supplied or `snapTarget`) and springs. `snap(value)` as [today](../primitives/GlassMotion.qml:37).
- signals `rested(at)`. `GlassMotion` becomes `Fluid` with `shown` → `to(1|0)`, so its three callers don't change.
- **not Qt's SpringAnimation**: it is I THINK(?) [unable to take an initial velocity](https://doc.qt.io/qt-6/qml-qtquick-springanimation.html) (its `velocity` is a speed limit), can't be held by a finger, and can't be tested in node. a `Behavior { SpringAnimation }` is fine only for cosmetic values no finger touches.

### surface progress

each of launcher, control center, notification center and bar owns one `Fluid`:

- 0 = gone, 1 = open. geometry reads `position` (it overshoots and rubber-bands); optics (veil, lens, ink) read `progress`.
- `isOpen` stays the shell's input and now means `to(1)` / `to(0)`. the window is mapped while `isOpen || held || !settled`; `rested(0)` is the existing [`hidden`](../primitives/GlassMotion.qml:35) → unmap.
- a surface that slides from an edge is a [Slide](../primitives/Slide.qml): that `Fluid` plus mapping, the reveal and who holds it ("strip" or "drag", one at a time). the notification center, the control center and the bar are three of them; [SlideDrag](../primitives/SlideDrag.qml) drags one back, [EdgePull](../primitives/EdgePull.qml) pulls one in.
- the shell keeps an owner that leaves off the books until its exit has played (`sliding` in [surfaces.ts](../primitives/surfaces.ts)); the same owner asked for again meanwhile turns around with its speed.
- a gesture calls `shell.request(which, true)` on its first sample ([ownership](../primitives/surfaces.ts:55) unchanged), then `grab/drag/release`. a release that snaps to 0 calls `request(which, false)` on `rested(0)`.
- a surface granted late (the previous owner is still leaving) starts at 0 and chases the finger on the `track` tuning instead of jumping. keyboard focus and the input mask switch on at the snap to 1, not during the drag.

### edge input

one small `PanelWindow` per strip per output (`EdgeStrips.qml`), overlay layer, `ExclusionMode.Ignore`, transparent, namespace `quickshell-edge`, no keyboard focus, no shader, no animation:

| strip | size | zones → gesture |
| --- | --- | --- |
| top left, top right | a quarter of the width × 8, corner included | bar; control center. pull down |
| top centre | the half between them × 8 | the launcher, by [the droplet](#the-droplet). pull down |
| right | 8 × (height − 2 × corner radius) | notification center, pull left; with navigation, swipe up or down for windows/workspaces |
| left (navigation) | same as right | swipe up or down for windows/workspaces |
| bottom (navigation) | full width × 8 | swipe either way for columns, up for overview |

with `QS_NAVIGATION=1`, the strip that receives a touch needn't own the gesture. [corner routing](../primitives/navigation.ts) uses the nearer bezel when the same motion has two meanings. for example, a leftward swipe near the bottom right changes columns if it starts nearer the bottom, but pulls in notifications if nearer the right. the horizontal edge wins a distance tie at the corner. early drift can change the preview; navigation commits only on lift.

**every edge shows [the launcher's drop](#the-droplet)** ([NavigationBlob](../primitives/NavigationBlob.qml)): after 3px or a 200ms hold, plain until a direction is decided. in from the right is the center's, so there only a hold or a move along the edge shows it, and it leaves as the center comes. it stays with the finger until the lift, however long that takes: going back only takes the action back. it is under the finger along the edge and never leaves it: into the screen it [stretches](./MOTION-MATERIAL.md), ever harder, by its own size. one going back in is caught where it is, and a second finger on the same strip takes over from the first and stretches it on; that is only play, as the action went when it landed. a third ends it. where a direction leads makes no difference to it, only to the glyph: bright while letting go acts, dim while not, and once shown it stays to the lift. it is that drop at every height it has, so it only gets a waist pulled further than an output is wide, and never lets go. moved along the edge its foot trails on the launcher's spring, by no more than [the same rule](./MOTION-MATERIAL.md) stretches a thing its size (14px at 200px/s, 40 at 1500), while its front stays within a few px of where it rests; the tail is gone 0.4s after it stops. its black is the bezel's running into it.

with `QS_EDGE_STREAM=1` too, [niri's passive stream](../EdgeStream.qml) covers eligible starts up to 50 physical pixels from a bezel, including over fullscreen apps, without widening the strips. it replaces the lisgd fallback below. the bar forwards only its bare ends for corner gestures. mouse clicks can still dismiss a panel, but mouse drags don't start edge gestures. [routing tests](../tests/edge-qt/tst_stream.qml) cover both input paths.

- a wayland touch that starts on a surface stays with it, so an 8px strip tracks the finger across the whole screen, also over the window the pull maps. niri and Qt's `PointHandler` both honour that, in every rotation: [edge-vm](../tests/edge-vm/test.nix) drives a real (uinput) touchscreen through niri.
- **the first frames of a pull draw nothing.** the center maps when the axis locks and stays hidden until its first capture (at most 250ms, then the black face), as on any opening; then the column catches up with the finger on `track` instead of jumping, 1:1 on top of that. so nothing flashes black, at the cost of a late start.
- the center's, control center's and launcher's strips map only where those open (`popupOn`): on any other output lisgd's fallback is the way in. the bar's is on every output; a pull brings out that output's bar and the release the others'.
- **taps on a strip are swallowed; niri can't forward them.** so the strip is exactly niri's 8px outer gap: nothing tappable is under it while windows tile. while the bar shows, the bar hosts the top handlers itself (its `SlideDrag` takes the touch from what was pressed once it is a drag, so taps are still taps) and the top strips take nothing once their finger has lifted, until the bar starts to leave. they stay mapped under it: a new window is on screen too late for a finger that lands right after `bar hide`. the panel comes out from under the bar, its edge still under the finger. that holds over a fullscreen window too: those pixels are the bar's already.
- **fullscreen on that output ([NiriState](../NiriState.qml) `clearOn`) unmaps its strips**, also under a focused floating dialog, and whenever niri's answer leaves it open: its IPC reads the same for a window maximized to the edges, so there is no strip over one either. the bar's and center's veil goes by the active window alone (`fullscreenOn`), so a dialog over a maximized window changes nothing. games keep every edge pixel and direct scanout; the shell behaves as it does today there.
- **one list says who takes what** (`claimsOver` in [shell.qml](../shell.qml)): the display prompt, the notices, the bar, the strips, then the open surface. each window leaves what those before it take out of its mask ([Cover](../primitives/Cover.qml)), since layer windows stack in the order they mapped. so a pull or a tap on a strip works over any open surface: the pull hands over by the usual exclusivity, a tap closes what a tap outside would. [edge-qt](../tests/edge-qt/tst_shell.qml) sweeps the screen for it, moving bar and panel included.
- **what takes a tap is what is drawn on top.** masks can't raise a window, so while the display prompt is up nothing else maps on its output (`prompted` in [shell.qml](../shell.qml)): the bar, the notices, the launcher and both centers wait for the answer, 15 s at most, then the one still asked for comes. what was open before stays under it, without the keyboard; notices already showing go too, their time held, and come back after it.
- **nothing ends in a line at the bar's lower edge.** the bar can't blur a panel: niri keeps the shell's glass out of every capture. so a panel over the bar blurs and fades out itself, over the 16px about that edge ([UnderBar](../primitives/UnderBar.qml): those px alone are drawn offscreen, only while something of it is under there), and its window goes on under the strip for it, without input. a bar that mapped over a panel gives way to it over the same px (`under` in [edgeblur.frag](../primitives/shaders/edgeblur.frag)) until the panel has left; the panel then only blurs, or it would fade twice. a bar that draws only a veil (niri blurs behind it, or a fullscreen window) can't give way, and the panel fades itself. a panel at rest starts right below them and is drawn as ever.
- **the control center makes room for the bar on a spring** (`keepClear` in [ControlCenter](../ControlCenter.qml)): its window spans the output and only what it draws moves, so the compositor resizes nothing. under a finger it stays where the finger has it and moves once that lifts.
- **a tap outside the control center never reaches a game**, also not between the bezel and a bar still on its way: the bar claims only what it covers, the catcher under it the whole output.
- **a surface that starts to leave lets go of the fingers on it**, the bar and the notification center too: a press or a pull on it comes to nothing, a pressed tile does nothing, a held slider goes back to the value it had (sliders set theirs on release only, so nothing was applied). a value released before that is kept.
- **opened by IPC on an output that isn't the focused one, the control center gets no keyboard**: Escape does nothing there, a tap outside and the toggle still close it. the shell never moves the focus for it.
- axis lock at 12px; the wrong axis cancels and the surface (if it mapped) springs to 0. with no panel requested, the top centre strip and bare middle of the bar preview the launcher after 3px inward or a 200ms hold. sideways drift below 12px leaves the hold armed. on the bar, moving 3px up first stops the timer so the finger can drag the bar closed. once the bead appears, the launcher keeps the finger until lift or cancellation. only real movement counts toward a throw, and only after axis lock.
- **the edges only open.** a pull, or lisgd's report of one, on an open center changes nothing. the control center and the bar are the same: the first closes by a drag up, a tap outside the tiles, Escape (it takes the keyboard while open) or its toggle, the bar by a drag up or its toggle, the launcher by a tap outside, Escape or its toggle. it closes by a drag toward the bezel, a tap outside, Escape, or `notifications toggleCenter`, the manual toggle, which is never deduped.
- **without the stream, lisgd keeps four fallback gestures**, retargeted to `qs ipc call edge fallback <top|topLeft|topRight|right>`, for games, a fast swipe whose first sample lands past 8px, and a shell that isn't running the strips. all of them open: the center, the control center, the bar (`topLeft`) and the launcher (`top`). lisgd's corners are 50px of the panel only: a swipe in the rest of an outer quarter which misses its strip reads as `top`, and opens the launcher.
- **one finger, one gesture.** the shell ignores a fallback while a finger that pulled is down, and for 300ms after it lifts, whether it opened or not ([edge.ts](../primitives/edge.ts) `edgeFallback`): lisgd's report may come after the user already closed the center or opened the launcher. one for a center already wanted asks for nothing. lisgd's edge is deeper than a strip, so an open center tells of the inward swipes from the rest of it (`following`, `ended`). worst cases: a shell stalled for more than 300ms reads the report late and opens a center that was closed, which a tap closes; or a second swipe that misses the strip and ends within those 300ms does nothing, and has to be repeated. a strip or center unmapped under the finger starts the 300ms early, so lisgd's report of that swipe may open the center: the fallback doing its job, as the strip gave the pull up.
- **a lisgd from before this** calls `notifications toggleCenter` on release, so with a new shell the strip looks inverted: a pull that opened is closed again, one put back opens. over fullscreen it toggles as before. that lasts until lisgd restarts (activation), and a new lisgd with an old shell loses the right swipe (`qs ipc call` exits 0 on a missing target, so there is nothing to fall back on). the new shell and the new lisgd ship together.
- **a second finger on the strip cancels the pull** (a bead only loses its action), and no pull starts until all have lifted. the strip sees only the fingers that landed on it: a three-finger swipe with one finger on the outer 8px and the others over a window still pulls the center, beside lisgd's column move.
- **the strip maps only once [NiriState](../NiriState.qml) is `ready`**: connected, with niri's workspaces and windows both replayed. a shell reloaded over a game never maps it, and a lost connection unmaps it. until then lisgd's fallback is the way in.
- input and focus reach the center only once it is drawn and no finger holds it. a pull let go before the first capture keeps its velocity for the reveal. the velocity is always the finger's own, never the column's catching up.
- **what can't be seen takes nothing.** a control center or notification center a finger has dragged out until only its shadow, or the gap beside its cards, is on screen has neither touch nor keyboard ([Slide](../primitives/Slide.qml) `takes`), until 12px of it are back. the finger still has it and can bring it back. if its lift was lost, a pull from its edge does.
- **an ending clears the fingers.** a surface closed, or asked for by name, and screens that go off, turn or leave: with the stream on, no finger from before counts any more, on any strip, bar or panel (`retire` in [shell.qml](../shell.qml)), as its lift may never come. closing by name what isn't open ends nothing. one that was there after all does nothing more.
- a drag that takes the center on its way in, below the threshold already, closes it only by moving toward the bezel from there.
- a move lisgd calls vertical never opens, however it started. lisgd's left, bottom, right-vertical and three-finger gestures are untouched.
- `edge` logs one context event per gesture (zone, caught | fallback, snapped to). widen the strip only if the catch rate says so; every px past 8 is over windows.

## per surface

| surface | finger | travel | release | at the bounds |
| --- | --- | --- | --- | --- |
| notification center | right strip in; drag the column out ([SlideDrag](../primitives/SlideDrag.qml)) | column width | `snapTarget`, opening from 120px or halfway, whichever comes first, closing past a third (`centerDismiss` in [center.ts](../primitives/center.ts)) | [stretches](./MOTION-MATERIAL.md) past open, its backdrop staying on the bezel |
| control center | top-right zone down; drag up on the panel | its own height, so its lower edge sits under the finger | `snapTarget`, 120px or halfway, whichever comes first, in either direction ([`edgeOpenFrom`](../primitives/edge.ts)) | [stretches](./MOTION-MATERIAL.md) below open; under a finger tiles and glass move whole, no fade, like the [center's](../NotificationCenter.qml); an open card takes the drag first, below |
| launcher | droplet, below. no drag back: a tap outside, Escape or its toggle closes it | 100 to detach | detach test, below | past where it tears off the panel [stretches](./MOTION-MATERIAL.md) after the finger |
| bar | top-left zone down; drag up on the bar | 32 | `snapTarget` | none |
| expansion card | drag up or down, on it or beside it ([layers](#layers-under-one-finger)) | [stretches](./MOTION-MATERIAL.md), out of shape | the finger past 96px (`gooCommit`), projected, into its tile; else home, both on the [goo spring](../controlcenter/goo.ts:19) | — |
| toasts | horizontal swipe on a card | card width | projected past half → dismiss with its velocity | rubber-band toward the screen centre |
| lists (center, grid, picker) | Flickable | — | Flickable's own | a finger's drag [stretches](./MOTION-MATERIAL.md) what is drawn past an end, a flick brings its speed; layout extent and scroll position unchanged ([Overscroll](../primitives/Overscroll.qml)) |
| buttons, discs, tiles, rows | press | — | `press` spring | — |
| slider, switch | [as today](../primitives/knob.ts) | — | — | slider knob rubber-bands 0–8px past either end |

**what wins under the control center's drag.** a slider locked to its axis, a hold that opened a card or a page, and any list that scrolls, for a finger on it (a grid or a card too tall for its place; such a card is still dragged by its header while it is at its top, or from beside it). otherwise a drag that starts on a control cancels its press.

### layers under one finger

**a drag moves the topmost layer that a tap in the same place would act on, and never one below it.** the layer is settled as the finger lands and kept until it lifts: if that layer closes meanwhile (Escape, IPC, a second finger), the rest of the drag moves nothing, rather than what was under it.

| stacked | who gets the drag |
| --- | --- |
| cards open in the control center, any tile's, any depth | the top one, on it or beside it in the panel's window, as a tap there closes it first. the ones under it and the panel hold still; the panel moves only with no card open ([`gripAt`](../ControlCenter.qml)) |
| a card on its way in or out | in: that card. out: that card where it is drawn, the next one down elsewhere |
| notices over the control center, the display prompt | themselves: each is its own window and takes what is drawn on top, so the panel never sees that finger |
| a group opened in the notification center | the center: the group opens in the list, not over it |

the card is a [Slide](../primitives/Slide.qml) as the panel is, so catching, second fingers and release are the same code, but with `give`: drawn, it hardly leaves its place.

**a finger pulls a card out of shape, it doesn't carry it.** any way it goes the card [stretches](./MOTION-MATERIAL.md) after it, and by the fraction of its size it is stretched up to 4% longer along the pull and narrower across it and 6% smaller ([`gooLean`](../controlcenter/goo.ts)). the morph waits where it was. what a release does goes by the finger alone, its distance and speed, never by what is drawn. iOS 26's control center, measured in a 60 fps recording of an iPad: 13pt down, 6.5 up and 7 sideways at the most, 2.4% longer and narrower at 12.5pt; home in some 200ms with 2pt of overshoot. there a drag never dismisses; the shrinking is ours, to say that here it does.

**a card is the tile it came from.** from its first frame until it has landed again the grid draws nothing of that tile, glass, light or ink, and nothing takes its place: pulled aside, a card shows what is behind the panel. the other tiles stay where they are. a card out of a row or a cell of another card is that row or cell, its fill included, which leaves its gap in the one below; everything else there stays. one that nothing on screen opens (IPC) leaves nothing.

**what a card shows is part of it**: its content, and the face of the tile or row it comes out of, are each laid out once and drawn onto the card's rect as it is that instant, moved, scaled and stretched alike. the face is gone by m .45, the content comes from .35, whole at .75 and sharp at .85 ([`crossfade`](../controlcenter/grid.ts)), both blurred by up to `layerBlur`. at rest it is scale 1 and nothing is drawn offscreen.

**a press belongs to the layer it began on.** when a card covers that layer, what was pressed or held in it lets go and does nothing, also once it is uncovered again; its controls stay off until then. nothing takes input before a frame of it has arrived ([`Slide.usable`](../primitives/Slide.qml)).

**a card opened from inside a card is another card, over it** ([Pages](../controlcenter/Pages.qml)): a display out of its row in the list, a member out of its cell in the connectivity group. it grows out of that row, 8px further in on each side, and goes back into it; the title of the one below stays in view above it ([`stackPanel`](../controlcenter/goo.ts)), so a tall one scrolls; the card under it keeps its place, size and scroll. a drag, a tap beside it, Escape and the back chevron each take the top one only; closing the panel takes all. confirm steps are not layers: they are part of the card that asks.

- a row or cell names what it opens (`opens: "displays:DP-1"`), nothing else: the card finds it by that when it opens and again when it closes, so a list may have changed meanwhile.
- a display unplugged closes its page and what is over it, not the list. one turned off is still listed, so its page stays.
- IPC for another tile's detail collapses everything, then opens that one; for the list under an open page, it goes down to the list; for another member of an open group, the first goes in, then the other comes out.
- each card refracts one half-res capture of everything under it. what is under it holds still, so that is drawn once, not per frame, and at rest nothing is drawn. on lgo-z2e's GPU at 1920×1200, median per frame: a morph 1.1 to 1.2ms with one card under it or two; with the desktop moving behind (~35 fps), 1.0, 1.3 and 1.7ms for one, two and three cards. drawing the content with the card adds up to .03ms to its median. the blur of an open or close costs 0.3ms at most (the control center: .8 against .5).

### opened and closed without a finger

a surface a finger carries travels the whole way. one that a tap opens or closes doesn't: with [`Slide.near`](../primitives/Slide.qml) set it starts `layerNear` (24px) short of home toward its edge, at `layerScale` (.95) about that edge, transparent and blurred by `layerBlur` (16px), and resolves all of it on one spring. closing is the mirror image, shorter. the numbers are [Tokens](../design/Tokens.qml) `layer*`.

| what | motion |
| --- | --- |
| a tap: the bar's clock, a tap outside, lisgd's fallback | in: ease-out, 95% in 125ms, done by 260. out: 95% in 85ms, done by 180 |
| a key or IPC: `qs ipc call`, Escape on the panel | none from rest. in flight it turns around like a tap, so it can't jump |
| a finger lets go toward open | on from there on `layerBack`, with its speed |
| a finger throws it out | dissolves from there, going on at the finger's speed for at most `layerThrow` (96px) |

- **two fluids, no hand-over.** `position` is only where a finger put the surface; `there` is how much of it has arrived. everything drawn reads both, always. so any of the above may interrupt any other without a jump, and offset, scale, opacity and blur can't run out one before another (a fade ahead of the slide once read as a flash).
- a pull that catches a panel on its way out takes it from where it is: it clears up under the finger, and past home it resists.
- input doesn't wait: mask and focus come with the first drawn frame.
- the blur is one layer over content and glass ([Arriving](../primitives/Arriving.qml)), there only while `there` moves; at rest and under a finger there is no extra pass.

**the bar and the launcher later.** both would set `near` (the bar less than its 32px, 8 say) and `back`, wrap what they draw in `Arriving` with their edge, place it by `slide.offset`, and multiply what fades with them (the bar's blur band, the launcher's veil) by `there.progress`; the shell hands them `keyed` as it does the two centers. the launcher is opened by a key nearly always, so mostly it would just be there.

**press (interactive glass).** on touch-down the glass springs to scale `1 + min(4 / shortSide, .06)` (small controls swell, cards barely move) and a glare centred on the touch point ramps in (one extra uniform on the existing draw, no new pass). held and dragged, a control that doesn't drag leans toward the finger by `rubberband(distance, 24)` and stretches along the move with [`stretch`](../primitives/knob.ts:48). release springs back on `press` and overshoots once. expansions still never reflow: scale and lean are paint transforms, hits and layout stay put.

## the droplet

attached, it is **bezel black** at the bezel and glass at its end, the [bezel bleed](./MATERIAL.md#bezel-bleed): "black belongs to the device", and a black shape needs no backdrop, so it draws on the first frame while the launcher's capture is still arriving. (with [frozen glass](../primitives/GlassBackdrop.qml) that capture would have the drop in it, so there it waits, as every surface does.)

two springs, both in [Launcher.qml](../launcher/Launcher.qml); the shapes are [droplet.ts](../launcher/droplet.ts), pinned by its tests. `position` is the launcher's [Slide](../primitives/Slide.qml) over `D = 100` px, held by the finger; `m` is the morph, 0 a drop, 1 the panel, and always springs. `d` = position × D, the finger's depth.

1. **bulge (d < 12).** nothing yet; at 12 the axis locks, the launcher window maps (empty mask, no keyboard) and the edge bulges under the finger.
2. **attached (d < D).** one field, drawn by the launcher's own [LiquidGlass](../primitives/LiquidGlass.qml) (`pour`), in the same pass as the panel it turns into: a neck and a drop of radius 51, both joined to the bezel by a smooth minimum of up to 57. the drop starts wholly behind the bezel and comes out at up to twice the finger's speed, slowing to it, so that its centre is under the finger as it tears off. the neck is as wide as the drop until the centre is 62px down: first a bulge with wide feet, then a finger with straight sides. only then does a waist form just under the bezel, and it lets go at 60% of the drop's width; held past that (no capture yet) it never gets under 55%. the drop goes with the finger, stretched past the middle half; the foot trails it on a spring, so a sideways pull slants the neck.

   the numbers are fitted to siri's droplet on an iPad mini, measured row by row in a 60 fps recording (a pt there and a logical px here are about the same size). the outline is within 4px a side of it down the whole pull, but at the feet just before the tear, where ours are up to 7 narrower. [the tests](../launcher/droplet.test.ts) pin five depths of it.
   **its glass.** black until the first live capture; then the veil opens from the bottom up on a spring (`seen`). its fade is the `attached: top` tint, t^2.5 over 97px from the bezel, however deep it hangs; as the waist forms the black comes 32px further down (`dropFade`), within .12 of siri's all the way. with frozen glass, or no capture, it stays black.
   **its light.** along the bottom runs siri's bright line: 1px, white added over the content, full straight down, about half at 30° and gone at 45° ([the edge light](./MATERIAL.md)). over siri's own backdrop it stands 137 luma above its sides, siri's 138. none on the black. all glass has it, so it stays on the panel the drop turns into.
3. **tear (d ≥ D while held, or `position + project(v) ≥ 1` on release).** `m` springs to 1 on `droplet`, once there is a capture to see through: the neck goes back to both ends, and the launcher's own glass takes the drop's outline over and grows it into the panel with [`gooFrame`](../controlcenter/goo.ts), its corners going from the drop's to the panel's. it is one rounded card, search field and results in it, however it was opened.
   **where.** where it tore off ([`dropPlace`](../launcher/droplet.ts)): its middle the drop's, its top the drop's top (54px down), growing down and to both sides, moved only as far as it takes to stay 32px off the output's edges. it stays there while it is open; what its results need changes its height alone, up to 480px or the output's edge, then they scroll.
   **its glass.** the drop's: black at its top, see-through at its bottom, the same t^2.5 stretched from the drop over the card's height, whatever that is ([`dropFade`](../launcher/droplet.ts)). its lower end keeps a veil of .47 (`dropClear`) where a hanging drop has .1: over a white window the lowest row's white ink needs that for 4.5:1, its muted ink for 3:1. the ink scales with the outline and comes in over `m` .4 to .9: nothing fades on a clock of its own.
4. **still held.** the panel hangs on after the finger and [stretches](./MOTION-MATERIAL.md), ever harder: 31 / 58 / 78px with the finger at 150 / 250 / 400. only the drawing stretches (`hangs` in [Launcher.qml](../launcher/Launcher.qml)): what a release does goes by the same position as ever. a second finger ends the pull, as on any strip. pulled back above 75px `m` turns around and the drop is taken back; between 75 and 100 it stays what it was. let go there, a torn one opens.
5. **let go.** input and keyboard are the launcher's from the release, and never before it. rows and the way back take taps from `m` .9; keys don't wait.
6. **let go early.** drop and neck go back into the edge on `surface`, then the window unmaps.
7. **settled.** both springs exactly at 1, it is the resting launcher again, pixel for pixel.

**from the bar's icon** it grows out of that icon and hangs under it, 8px off the bar and the screen's edge, on `release`; a tap on the icon again takes it back in, as quickly as [any way out](#the-droplet). outline and ink are the drop's own ([`gooFrame`](../controlcenter/goo.ts), `dropInk`), all black where it leaves the bar, its lower end clearing to .47 as it grows (`dropVeil`). the shell hands over who asked last (`launcherTrigger` in [shell.qml](../shell.qml)) and the launcher takes it as its window maps, so one turned around or left by the bar stays the icon's until it has left, and the next goes where its own opener says; one opened any other way stays where it was, even if the icon closes it. while it grows it is drawn over the icon, which still takes the tap that turns it around.

**by key, IPC or over a game** it has nothing to do with the edge: it grows in place, in the output's middle, by 14px a side as its glass materializes, on `surface`, keyboard at once. its glass is the droplet's panel's, black at the top and .47 at the bottom, faded in whole; so is the icon's. asked for by name mid-pull (`launcher open`, `launcher search`), it opens where the drop is and the finger has no more say.

**dismissed**, by a tap outside, Escape, its toggle or something launched, it fades where it is, 14px smaller a side, or back into the icon, on `dropExit` (ω 80): 5% left after 60ms, 1% after 85. one still growing out of the drop does the same from what it is. asked for again by key or by its icon meanwhile it turns around, but one that came out of the edge, panel or drop, is finished at once (`renew`) and the new one opens in its own place; with frozen glass after the settle, for a clean capture.

**a pull after that is always a new droplet**, however soon: what is left of the old panel unmaps as the pull locks its axis, and the drop comes out of the edge under the finger with an empty query. it doesn't wait for a settle either (`lastOwner` in [shell.qml](../shell.qml)): no capture has the launcher in it. only a drop that is itself going back in is caught where it is. while another surface has the screen the pull waits.

the launcher plays an exit, but nobody waits for it: with live glass the next surface maps after the 200ms settle ([surfaces.ts](../primitives/surfaces.ts) `exitHolds`), whether it has left or not, as the closed one takes no input and niri keeps it out of captures. as nobody waits, it has its own watchdog: 1s after the close it unmaps, at rest or not. with frozen glass it waits, as for the others.

not built: a drag on the open launcher that closes it, and reduced motion (slice 5).

## idle and cost rules

- **nothing runs when settled.** `Fluid`'s FrameAnimation is off unless `held || !settled`; settling snaps to the target and zeroes velocity ([as GlassMotion does](../primitives/GlassMotion.qml:53)). a held finger that stops moving produces no property change and no frame.
- strips are transparent windows with handlers only. the droplet is the launcher's one glass pass, larger while it hangs, no second one; the very first drop after a start also draws the rows, unseen, so the tear doesn't pay for their first frame; the press glare is a uniform, zero when not pressed.
- no new captures, no new ShaderEffectSource. tracking a surface moves an item over the capture its window already owns.
- shell.qml counts unsettled `Fluid`s; `qs ipc call fluid active` returns the count.

**how to check:** `fluid.test.ts`: every tuning settles from any `(x, v)` in range within 2s of simulated frames, and `springStep` after settle returns the same state. on the scratch shell: `fluid active` is 0 two seconds after each interaction; with `QT_LOGGING_RULES=qt.scenegraph.time.renderloop=true` an idle 5s window logs no frame (I THINK(?) that's the category name; any per-frame log works); shell CPU over 10 idle seconds matches the commit before.

## risks

- **touch grab: proven** in a VM with a real touchscreen device (slice 2), not yet by a finger on the panel.
- **can't inject touch in a nested niri.** recordings drive the handlers with a virtual pointer drag; touches run in [edge-vm](../tests/edge-vm/test.nix), and offscreen in [edge-qt](../tests/edge-qt/run.ts). how it feels needs the owner's finger on the device after merge.
- **catch rate at 8px.** a fast swipe's first sample can land past the strip; it then opens on release instead, without following. measured by the `edge` events before widening.
- **first-frame latency.** [~25–45ms](./RESEARCH.md:111) to the first capture; the droplet hides it (black), the two side panels can't. they slide in on the black fallback face for those frames or start a frame late; pick by eye.
- **a new shell with the old lisgd** (a reload before the activation): no bar from the top left corner over a game until it restarts. a new lisgd with the old shell: `topLeft` does nothing, `top` toggles the bar. ship them together.
- **double fire.** a strip gesture and lisgd's fallback both end on the same release; only a pull that was put back can be undone by it, and only past 300ms ("edge input").
- **projection constants** are iOS scroll physics in points; I THINK(?) they'll want retuning for an 8.8in panel at 1.5×.

## slices

every slice: `timeout 120 node --experimental-strip-types --test` on the touched packages, bundle freshness ([build.ts](../primitives/build.ts)), `build-shaders.ts --check` if a shader changed, qmllint on changed files, a full scratch-shell load on lgo-z2e in a [nested niri](./DEV.md#nested-niri-on-lgo-z2e) with no QML warnings (skip while a game runs), and a recording by the coordinator's headless sway → nested niri → wf-recorder method. never the live shell.

1. **springs and squish** (no new input) — `primitives/{fluid.ts,fluid.test.ts,Fluid.qml,GlassMotion.qml,build.ts,FrameLogic.js}`, `design/Tokens.qml`, `controls/{Button,RoundToggle,MenuItem}.qml`, `NotificationCenter.qml`, `primitives/center.ts`.
   - press springs replace the scale Behaviors; notification center's `dragDx` folds into its `Fluid`, released with its velocity and `snapTarget`.
   - done: a tile swells and bounces under a press and can be re-pressed mid-bounce; a flick closes the center from under a third of its width; a drag out and back reopens without a jump. tests: conversion, projection, rubberband monotonic and bounded by `dim`, retarget keeps velocity, settle. idle checks above pass.
2. **right edge follows** (1) — `EdgeStrips.qml`, `shell.qml` (`edge` IPC, dedupe, fullscreen unmap), `NotificationCenter.qml`, `../niri/home.nix` (three lisgd lines).
   - first: the touch-grab probe in the scratch shell (pointer), then the strip.
   - done: the column sits under the finger from the edge, reverses mid-pull, snaps by projection; a vertical edge swipe still changes workspace; no strip is mapped over a fullscreen window (`niri msg layers` in the scratch niri); fallback toggles when the strip is disabled. evaluate lgo-z2e's home activation for the nix change.
3. **top-right and top-left** (2) — `ControlCenter.qml`, `Bar.qml`, `EdgeStrips.qml`, `shell.qml`.
   - control center and bar gain a `Fluid`; the bar hosts the top handlers while shown.
   - done: both follow, reverse and snap; taps on bar items still land; a tap outside or Escape closes an open expansion first, then the panel; launcher ↔ controls handoff mid-drag never shows two owners.
4. **droplet** (3) — `launcher/{droplet.ts,droplet.test.ts,Launcher.qml}`, `primitives/{LiquidGlass.qml,shaders/liquidglass.frag{,.qsb}}`, `EdgeStrips.qml`, `Bar.qml`, `shell.qml`, `../niri/home.nix` (`topLeft`). built as [above](#the-droplet).
   - checked by `droplet.test.ts`, [edge-qt](../tests/edge-qt/tst_droplet.qml) (a case per trap, the sweep), [edge-vm](../tests/edge-vm/test.py) (a real touchscreen; every character typed right after opening arrives) and a pixel comparison of the resting launcher.
5. **the rest** (1; parallel with 2–4) — toasts' swipe and [their fixed-duration animations](../NotificationPopups.qml), list rubber-banding, slider end stretch, the touch-point glare, reduced-motion token. done: no `NumberAnimation` left on a value a finger can move; `rg` inventory in the PR.

## decisions for the owner

1. **top edge:** decided: the centre pull is the launcher, the bar has the top-left quarter.
2. **over games:** strips off, release-only toggles as today (proposed), or 4px strips that track but take edge touches from the game.
3. **strip width:** 8px (no window pixel covered, some fast swipes fall back) or wider (better catch, swallows taps in a maximized window's outer rows).
4. **press direction:** glass swells under the finger (proposed, I THINK(?) iOS 26's behaviour) or shrinks as the buttons do now.
