# one stain across the glass

references (the spec): [1 dark pill](./refs/1-dark-pill.jpg), [2 siri, stained → clear](./refs/2-siri-stained-to-clear.jpg), [3 home, clear](./refs/3-home-clear.jpg), [4 toolbar, clear pills on a fading bar](./refs/4-toolbar-clear-pills.jpg), [5 glass pills over text](./refs/5-composer-pills-over-text.jpg), [6 glass menu over text](./refs/6-menu-over-text.jpg). content (text, icons) sits on top of the glass and is never refracted; Apple keeps it legible with vibrant ink, not keylines, and avoids glass on glass.

## bezel bleed

black belongs to the device, not the widget. the island in [Siri](./refs/2-siri-stained-to-clear.jpg) and the bezel above the [toolbar](./refs/4-toolbar-clear-pills.jpg) turn into glass as they extend into the screen. a floating panel has no black source.

- the host passes `attached` (a set of physical sides, default `none` → clear) and fade lengths per side. count painted contact, including a continuous bridge through the bar, never a transparent window anchor, shadow or scroll clip.
- measure inward from each contact on the undisplaced face and bevel, excluding spill. start with `t = clamp(distance / length, 0, 1)`; mix opaque [bezel black](../design/Tokens.qml:129) into clear by `t^2.5`. at a corner take the **smaller t**: either edge stays black, no double tint. follow the rounded cutout, not its bounding box.
- start with one visible bar height for the bar and side contacts, three for hanging panels’ top fade; cap each at the available depth. measure once per joined body, never per row. these are tuning values, not measurements.
- abut [ScreenCorners](../ScreenCorners.qml:11) at the same opaque `#000000`; no smooth-min across windows. suppress rim, bevel and shadow on joined sides. keep the [reverse arcs](../NotificationPopups.qml:107) in the same fade; light only the exposed outline.
- where a panel meets the bar, pass its contact span including the arcs to both painters. carry solid black through that span of the bar, taper back to the normal bar fade at the shoulders and interrupt the bottom rim there. start the panel fade at that shared black seam. use the [actual inset](./DESIGN.md#one-outline-one-rim); without a bridge or direct top contact, drop `top`.

**launcher:** recommend (a) floating and clear. keep [search fixed above results](../launcher/Launcher.qml:252); the cost is keeping results legible over busy windows. (b) for Siri’s silhouette, hang it from the top bezel through the bar, fade down to clear **before** a bottom search field. that needs a bar join, reordered results and a stable field position as results shrink or the keyboard opens.

**branch changes** (`feat/quickshell-glass-*`):

- `bar`: replace the partial top tint with opaque contact, keep wallpaper sampling and mask the rim at joins.
- `cc`: keep five separate clear cards. neither a new strip nor a stained first card: the [side padding](../ControlCenter.qml:113) and [top gap](../ControlCenter.qml:153) belong to the transparent window.
- `launcher2`: remove `headerFade` and the inverted Siri comparison. keep the waist and flat field/back fills; compare both lobes with [clear glass](./refs/3-home-clear.jpg).
- `ink`: make faint grey the clear endpoint, not a second black ramp. use vibrant ink on clear areas and light ink over black. check muted text on white and stripes.

I THINK(?) separately rounded coordinates at 1.5× could expose a one-pixel seam. check the corners and arc endpoints on white while the stack opens, with the bar reserved and over fullscreen.

this supersedes the stained default, fixed veil endpoints, inset search lenses and inverted launcher test below. **†** marks revised assignments.

## targets from the owner's three crops

source pixels and mean RGB (0–255), not alpha. settings below are proposed fits.

- 1 · Siri: body y≈18–1292; field y≈1140–1240. ten-row means in the gap x=725–740 vs 2 at y=960, 1125, 1185, 1275: 1/106, 24/112, 38/97, 79/111. open over the last ≈320px. the field at y=1185 reads ≈60 vs ≈36 beside it.
- 2 · home, 920×2000: the calendar's bright rows y=205–206 and 1025–1026 read ≈156 and 170 vs ≈102 and 110 just inside (x=300–669). adjacent-row differences settle roughly 27–32px in: ≈4% of the 822px calendar, ≈12% of the 236px dock. allow ≈16% on the 170px folder. cap the width rather than scaling it forever.
- 3 · dark pill, 1206×348: one waist, black crown, reversed lettering around y=330–336 just above the y≈342 glint. test for reversed **order** of features, not a brighter border.

## material contract

- one `tint` per `LiquidGlass` or [Frame](../primitives/Frame.qml:113), not per lobe: joined shapes share one continuous ramp. `stained` (default, black veil .94), `clear` (a faint grey veil, `clearVeil` .22), or `fade(from, to, startVeil, endVeil)`.
- endpoints are fractions of visible bounds excluding [bar overscan](../Bar.qml:56) and spill. project the **undisplaced** pixel onto the segment, clamp t to 0–1 and mix veils by t^2.5 for the late opening in 1. default .99 → 0; coincident endpoints use the start value.
- keep [Snell and depth/slope correction](../primitives/shaders/liquidglass.frag:145). start bevel width w = min(14 logical px, 16% of shortest side), thickness 3w, IOR 1.5, refraction 2, inversion allowed. target peak travel ≈.58 of a small pill's height. no frost, saturation adjustment or centre displacement.
- combine refraction, Fresnel, contact and glare **before** the veil; clamp RGB, lift toward white by .03 for clear glass, then multiply by (1 − veil). remove [rimVeil and the late raw-colour mixes](../primitives/shaders/liquidglass.frag:182). keep centre samples free of edge lighting. null source: opaque black interior, no lift.
- last, draw a white 1 logical px inner rim: .40 at top-left, .42 along the bottom, .10 on quiet sides; scale by (1 − .88 × veil). keep coverage and the exterior shadow separate. no wallpaper in the glint.

## proposed assignments, both themes

| surface | material and placement |
| --- | --- |
| [screen corners](../ScreenCorners.qml:11) † | solid bezel cutouts, not glass; no rim |
| [bar](../Bar.qml:22) † | top + flush ends → clear inward over wallpaper; rim only along the exposed bottom |
| [notifications](../NotificationPopups.qml:162) † | top through the bar + flush right → fade down and left across one stack, including both arcs |
| [launcher](../launcher/Launcher.qml:272) † | `none`: clear floating header and results, search above, one waist; `launcherGlass` veil .45 and `launcherInk` (see below) |
| [control center](../ControlCenter.qml:87) † | `none`: five inset clear cards, one snapshot, open gaps; no edge strip |
| [volume OSD](../overlays/OsdVolume.qml:19) | clear floating pill, not attached to a screen edge |
| search, back, buttons, switch tracks † | flat lighter fills for launcher search and back; clear inset lenses elsewhere. preserve focus, pressed, checked and disabled cues |

keep [glassInk](../design/Tokens.qml:187) for dark regions. clear glass uses vibrant ink, as Apple does: the faint veil dims the backdrop, and [VibrantInk](../primitives/VibrantInk.qml) samples an 8×8 grab of the backdrop under the frame once per placement and flips `Frame.ink` to `glassInkDark` when its veiled luminance passes the white/black contrast tie ([pickInkTone](../primitives/glass.ts)). the content stays hidden until the first reading (`Frame.inkReady`, at most 150ms), so it never fades through the wrong ink; a parent moving re-samples (`placementKey`). it averages the whole face, so a label over a small bright patch on a dark face keeps light ink; per-region ink would sample sub-rects of the same grab and hand each child its own tone, without changing `Frame.ink`'s callers. no keyline; check the weakest label on white. don't darken the bevel to fix text.

the launcher is the exception to .22: up to 480px tall over whatever is open, its subtitles lost the painted wallpaper at .22 (modelled weakest subtitle 1.0:1). it takes [launcherGlass](../design/Tokens.qml) (`clearVeil` .45, still clear) and [launcherInk / launcherInkDark](../design/Tokens.qml) (fg pure white/black, muted #D6D6D6 / #262626) through `Frame.spec`, `lightInk` and `darkInk`; the field fill drops to 8% white so the placeholder holds. measured on lgo-z2e, weakest title / subtitle / placeholder: wallpaper 4.98 / 3.27 / 3.15, white 5.39 / 3.88 / 5.05, stripes 9.54 / 6.56 / 6.56, dark 17.2 / 11.9 / 11.9. whole-face ink sufficed; per-region ink wasn't needed at this veil.

## two draws for two outlines

- [union](../primitives/shaders/liquidglass.frag:109) hides enclosed rims. draw a second, tightly bounded `LiquidGlass` between body and controls using the [same texture](../primitives/GlassBackdrop.qml:46). batch up to five nearby disjoint lenses per draw, never another capture.
- displace independently, reapply the parent veil, then lift .10 toward white and add the inset rim. this approximates a flat parent without punching through black. track scroll, resize and ancestor movement in [origin](../primitives/LiquidGlass.qml:56). keep row highlights flat.
- keep [five named rect/radii pairs](../primitives/shaders/liquidglass.frag:45). replace `veil`/`rimVeil` with two aligned `vec4`s: endpoints in painter px (translate the parent segment into child space), then start veil, end veil, base lift, inset lift. bind as QML `vector4d`. no new samplers or shape arrays.
- default `merge=0`: branch to plain minimum **before** [division by k](../primitives/glass.ts:71). keep one grouped card draw, scroll mapping and hit mask. opt into k=24 only for the launcher's touching lobes. halfway across each 8px card gap distance must be +4, not −2: shadow allowed, no face or rim.

## one slice after the bar

1. update [Tokens.qml](../design/Tokens.qml), `primitives/{Frame,LiquidGlass,GlassBackdrop}.qml`, `primitives/shaders/liquidglass.frag` and `.qsb`, `primitives/glass.ts`, generated `FrameLogic.js` and `frame.test.ts`. raise the [capture deadline](../primitives/GlassBackdrop.qml:62) to 250ms; reveal on first frame, latch black on timeout until unmap.
2. wire `Bar.qml`, `launcher/Launcher.qml` (field + back in one extra draw), `ControlCenter.qml` and `overlays/OsdVolume.qml`. keep [notification capture and rules](./DESIGN.md#device-slices) for that rollout; don't migrate every button in this slice.
3. mirror projection, shading and hard minimum in TS. test clamps, midpoint, reversed/diagonal/degenerate ramps, spill and inset alignment on resize. [sample](../primitives/frame.test.ts:144) the outer body's bevel inside the hairline: nonzero displacement, every channel ≤.06 at veil .94 even on white. verify reversal and flat centre at 0. replace [neck assertions](../primitives/frame.test.ts:262) with open gaps; retain launcher seam and slot tests.
4. rebuild both outputs; run [shader freshness](../primitives/build-shaders.ts), frame and launcher tests, [QML lint](../justfile:20). on lgo-z2e capture both themes over painted wallpaper and labelled red/blue stripes (inject each into the bar too). test timeout, late frame, reopen, typing, back, OSD retrigger, scroll and expansion. compare idle/moving frame cost to post-bar.
5. pair equal-scale crops: launcher beside 1 (opposite fade, black sidewall, inset rims); card and OSD beside 2 (centre alignment, stretched band, white rim). check stripe reversal against 3 and all four gaps at 3×. on failure restore just this slice's sources and both generated files together to post-bar.
