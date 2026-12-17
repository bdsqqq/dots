# one stain across the glass

references (the spec): [1 dark pill](./refs/1-dark-pill.jpg), [2 siri, stained → clear](./refs/2-siri-stained-to-clear.jpg), [3 home, clear](./refs/3-home-clear.jpg), [4 toolbar, clear pills on a fading bar](./refs/4-toolbar-clear-pills.jpg), [5 glass pills over text](./refs/5-composer-pills-over-text.jpg), [6 glass menu over text](./refs/6-menu-over-text.jpg). content (text, icons) sits on top of the glass and is never refracted; content on glass is always light; the veil carries legibility, not keylines, and we avoid glass on glass.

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
- `ink`: make faint grey the clear endpoint, not a second black ramp. content on glass is always light ink; tune the veil by eye against refs 3 and 6, over the wallpaper and over white.

I THINK(?) separately rounded coordinates at 1.5× could expose a one-pixel seam. check the corners and arc endpoints on white while the stack opens, with the bar reserved and over fullscreen.

this supersedes the stained default, fixed veil endpoints, inset search lenses and inverted launcher test below. **†** marks revised assignments.

## targets from the owner's three crops

source pixels and mean RGB (0–255), not alpha. settings below are proposed fits.

- 1 · Siri: body y≈18–1292; field y≈1140–1240. ten-row means in the gap x=725–740 vs 2 at y=960, 1125, 1185, 1275: 1/106, 24/112, 38/97, 79/111. open over the last ≈320px. the field at y=1185 reads ≈60 vs ≈36 beside it.
- 2 · home, 920×2000: the calendar's bright rows y=205–206 and 1025–1026 read ≈156 and 170 vs ≈102 and 110 just inside (x=300–669). adjacent-row differences settle roughly 27–32px in: ≈4% of the 822px calendar, ≈12% of the 236px dock. allow ≈16% on the 170px folder. cap the width rather than scaling it forever.
- 3 · dark pill, 1206×348: one waist, black crown, reversed lettering around y=330–336 just above the y≈342 glint. test for reversed **order** of features, not a brighter border.

## material contract

- one `tint` per `LiquidGlass` or [Frame](../primitives/Frame.qml:113), not per lobe: joined shapes share one continuous ramp. `stained` (default, black veil .94), `clear` (a faint grey veil, `clearVeil` .38), or `fade(from, to, startVeil, endVeil)`.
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
| [launcher](../launcher/Launcher.qml:272) † | `none`: clear floating header and results, search above, one waist |
| [control center](../ControlCenter.qml:87) † | `none`: five inset clear cards, one snapshot, open gaps; no edge strip |
| [volume OSD](../overlays/OsdVolume.qml:19) | clear floating pill, not attached to a screen edge |
| search, back, buttons, switch tracks † | flat lighter fills for launcher search and back; clear inset lenses elsewhere. preserve focus, pressed, checked and disabled cues |

content on glass is always light ([glassInk](../design/Tokens.qml:187)); the veil carries legibility; no polarity flip. tune `clearVeil` by eye against refs [3](./refs/3-home-clear.jpg) and [6](./refs/6-menu-over-text.jpg), not by contrast ratios. no keyline; don't darken the bevel to fix text.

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

## surfaces and stacks (HIG)

one functional plane, not a pile of lenses. use [depth to show hierarchy](https://developer.apple.com/design/human-interface-guidelines/spatial-layout#Depth) (a visionOS analogy), [disclose detail on demand](https://developer.apple.com/design/human-interface-guidelines/layout#Visual-hierarchy) and keep [content distinct from controls](https://developer.apple.com/design/human-interface-guidelines/materials#Liquid-Glass). this proposal supersedes the five-card column and inset lenses above. numbers are shell tuning in logical px unless measured or attributed; [rollout](./DESIGN.md#device-slices).

### back to front, per output

- **0 · desktop → 1 · shell glass.** one [live output capture per window](../primitives/GlassBackdrop.qml:2), shared by siblings: bar, launcher lobes, control center cards, notification body or volume pill. niri hides the glass layers from capture, so it never sees itself; [`liveBackdrop: false`](../design/Tokens.qml) falls back to one frozen frame per showing. bar falls back to the [wallpaper](../primitives/GlassBackdrop.qml:34); only physical contacts get [bezel bleed](#bezel-bleed). keep the 250ms black fallback for the first frame only.
- **2 · content and controls.** flat fills, rows, stack faces, symbols, then pinned controls. light [ink](../design/Tokens.qml:187) in both themes, even on blue. use the veil, never contrast gating or a polarity flip (our departure from [adaptive color](https://developer.apple.com/design/human-interface-guidelines/color#Liquid-Glass-color)). [avoid glass on glass, 219 13:24](https://developer.apple.com/videos/play/wwdc2025/219/?time=804); only an active [knob](../primitives/KnobLens.qml:2) lenses its own track, not its label ([adoption](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass#Controls)).
- **3 · one transient picker.** promote the source instead of laying another lens on it. as a sibling above the grid, refract a blurred live composite of levels 1–2; paint picker ink last. this deliberate exception follows [11](./refs/11-ios-cc-wifi-menu.jpg) and [13](./refs/13-macos-bluetooth-menu.jpg), not a general license to nest glass.

**own space, not just z.** [OSD](../overlays/OverlayHost.qml:82), [control center](../ControlCenter.qml:40) and [notifications](../NotificationPopups.qml:63) all claim top right. keep the [existing OSD suppression while controls are open](../shell.qml:23). move the pill to bottom center, 24 clear of the edge; reserve its full bounds including shadow. let it coexist with right-hand notices only when disjoint.

- launcher and control center are mutually exclusive; latest open wins. while controls own the right, float notices **top left** with 16 clearance below the bar and from the side: round all corners, no arcs, `contactSpan = 0`, clear tint. otherwise restore the hanging right stack and [bar bridge](../shell.qml:258). update [capture origin](../NotificationPopups.qml:100) and mask together.
- before capturing into a vacated slot, finish moving or unmapping the previous owner; never photograph its exit. while launcher owns focus or notices can't fit, park notices (no paint, mask or span), pause local expiry, keep the [server and sender-close path](../NotificationPopups.qml:108) alive. resume pending notices on release. cancel OSD on launcher open. never replay a stale OSD.

### scroll past the fold

[HIG](https://developer.apple.com/design/human-interface-guidelines/scroll-views#Scroll-edge-effects): prefer automatic, one effect per view, only behind floating UI; align heights across panes. [soft](https://developer.apple.com/documentation/swiftui/scrolledgeeffectstyle/soft) blurs gradually; [hard](https://developer.apple.com/documentation/swiftui/scrolledgeeffectstyle/hard) gives dense bars or pinned headers a nearly opaque boundary, with uniform treatment through bar **plus** accessory height ([219 9:41](https://developer.apple.com/videos/play/wwdc2025/219/?time=581)). no fixed px height here. don't stack styles ([356 11:43](https://developer.apple.com/videos/play/wwdc2025/356/?time=703)).

- follow the actual overlap ([UIKit](https://developer.apple.com/documentation/uikit/uiscrolledgeeffect), [284 11:20](https://developer.apple.com/videos/play/wwdc2025/284/?time=680)); choose edges [per scroll view](https://developer.apple.com/documentation/swiftui/view/scrolledgeeffectstyle(_:for:)). extend [results](../launcher/ResultList.qml:33) **behind** the stationary [44px search row](../launcher/Launcher.qml:320), not just up to it. inset first row by header + gap; clip to the lobes. keep keyboard selection wholly in the sharp area. [7](./refs/7-app-library-edge-blur.jpg) shows blurred icons behind sharp search and crisp rows from AltStore down.
- take a live [ShaderEffectSource](https://doc.qt.io/qt-6/qml-qtquick-shadereffectsource.html#hideSource-prop) of the scrolling viewport only, `hideSource: true`; replace its paint once, not its input. exclude header, backdrop and effect itself. use one variable-radius pass on premultiplied pixels, not a dark gradient over the window.
- let `S(t) = u²(3−2u)`, `u = clamp(t,0,1)`. per edge, `b = S(hidden/16) × S(1−distance/band)`; hidden = scrollable px remaining on that side, distance measured inward from viewport edge. take max, not sum. blur radius `10b`, multiply premultiplied RGBA by `1−.85b`. use header depth + 12 under search, 32 at bare edges. zero at each true end; bypass on short lists.
- apply to launcher results, control center grid and overflowing [notification list](../NotificationPopups.qml:205). at a bare edge the short blur/fade is **our** continuation cue, not Apple's rule: preserve part of a row ([scroll hints](https://developer.apple.com/design/human-interface-guidelines/scroll-views#Best-practices)). never blur the pinned controls, outer bezel or stationary glass under the list.

### cards that recede

[8, 920×2000](./refs/8-notification-stacks.jpg), source px: across x=175–744 the mail stack's mean-luma rim peaks at y≈1220, 1238, 1257. front inset ≈32 (width 856); visible arcs inset ≈72 and 95 at y=1223 and 1241 (chords 776 and 730, **not** hidden card widths). the lower three cards' straight sides inset ≈32, 42, 109 (widths 856, 836, 702). a still gives proportions, not timing.

- **grouped:** same app, newest first; keep summary and [actions](https://developer.apple.com/design/human-interface-guidelines/notifications#Notification-actions) on the front. count opens individual rows. for `d = 1…min(count−1,2)` anchor a blank face at the front's bottom center, scale `1−.06d`, offset bottom by `.022 × frontWidth × d` (≈7 per layer at 320), opacity `1−.2d`. reserve those peeks in layout. no hits or text on the backs; expiry belongs to each notification, not a recycled delegate.
- **scroll-back:** use untransformed row top `y` in viewport, header bottom `H` (0 if absent), row height `h`, following gap `g`. below H leave it alone. once `y < H`, let `t = clamp((H−y)/(h+g),0,1)`, `p = S(t)`. paint top at `H−min(24,.2h) × (2t−t²)`, scale about top center by `1−.10p`. the next row keeps moving at finger speed and covers it.
- draw later rows in front; clip covered ink to prevent show-through. opacity `(1−.30p) × (1−S((t−.8)/.2))`; blur `max(6p,10b)` once. retire at `t=1`; keep delegate alive until then. no taps through a covering row; only resting targets activate. use one transform per notification group or control center row band, including its faces and ink. leave layout heights, scroll extent and hanging silhouette alone.
- make the [currently inert list](../NotificationPopups.qml:210) flick on overflow. on the control center use separate painters for overlapping depths: [union](../primitives/glass.ts:95) would erase the front edge. pass transformed rects/radii in viewport coordinates, not a scaled snapshot ([placement tracks x/y only](../primitives/glass.ts:351)).

### control center · 1280×800 landscape

[CONTROLS.md](./CONTROLS.md) supersedes the fixed slots, gestures and focus rules below; keep the material levels and picker sampling.
use the [iOS grid](./refs/9-ios-control-center.jpg) with [Mac horizontal slider cards](./refs/12-macos-control-center.jpg). right-align four 88px columns with 12px gaps and 16px outer padding (420 total); on narrow screens reflow to two columns and make wide modules span both. leave gaps open, no enclosing slab. [horizontal travel](https://developer.apple.com/design/human-interface-guidelines/sliders#Best-practices) keeps vertical flicks distinct from adjustment with the [existing axis lock](../controls/Slider.qml:16). all targets ≥44×44, including chevrons and switches.

- **upper left 2×2:** connectivity tile. two 1×1 round [toggles](https://developer.apple.com/design/human-interface-guidelines/toggles#Best-practices) for [Wi-Fi](../NetworkModule.qml:178) and [Bluetooth](../BluetoothModule.qml:257), then a separate status/disclosure row. blue active fill plus changed glyph and accessible state, [never color alone](https://developer.apple.com/design/human-interface-guidelines/color#Inclusive-color). show pending, not guessed success ([controls](https://developer.apple.com/design/human-interface-guidelines/controls#Best-practices)).
- **upper right:** two 2×1 pills, icon + title + value ([anatomy](https://developer.apple.com/design/human-interface-guidelines/controls#Anatomy), [ControlWidget](https://developer.apple.com/documentation/swiftui/controlwidget#overview)): [output / current sink](../ControlCenter.qml:226) and [battery % / power mode](../BatteryModule.qml:136). keep charge and watts in detail, not a dense [status tile](https://developer.apple.com/design/human-interface-guidelines/widgets#Best-practices).
- **below:** 4×1 [display](../BrightnessModule.qml:85) then 4×1 [sound](../ControlCenter.qml:185), percentage and sound on/off switch in a 44px header, 44px track target below. use side insets only. keep `Slider`, `Switch` and their lenses. five resting silhouettes fit [one draw](../primitives/glass.ts:41). use [Frame metrics](../primitives/Frame.qml:77) for corners; flat highlights within.
- **expand:** tap disclosure, not the radio. the tile's slot stays reserved and nothing reflows: the expansion lifts into a level-3 layer and grows from the tile to its size over the neighbours ([CONTROLS.md](./CONTROLS.md#place-it), refs [14](./refs/14-expand-rest.jpg)–[16](./refs/16-expand-open.jpg)). show back + two large [radio details](./refs/10-ios-cc-connectivity.jpg) with status, switch and list chevron; retain [scan/stop](../BluetoothModule.qml:247). one expansion, not [stacked sheets](https://developer.apple.com/design/human-interface-guidelines/sheets#Best-practices).
- **pick:** tap the chevron, output or battery pill. grow one [popover](https://developer.apple.com/design/human-interface-guidelines/popovers#Best-practices) from that source, clamped inside the panel. freeze grid scrolling; scroll only the picker. reuse [MenuItem](../controls/MenuItem.qml:37) with 44px rows and a [checkmark](https://developer.apple.com/design/human-interface-guidelines/lists-and-tables#Best-practices) for current state. keep [primary actions outside](https://developer.apple.com/design/human-interface-guidelines/pull-down-buttons#Best-practices); [dynamic lists may scroll](https://developer.apple.com/design/human-interface-guidelines/menus#Organization). include picker and panel in the input mask; take keyboard focus only for the picker. selection, tap elsewhere in panel or escape returns focus to source. outside panel stays [click-through](../shell.qml:215).
- live sample only while presented: flatten stationary grid **without promoted source** over the matching frozen crop (also fills transparent gaps), blur ≈10px, then lens that texture. include sampling margin for blur and bevel. no recursive capture. in [11](./refs/11-ios-cc-wifi-menu.jpg) aim for blue blobs beneath sharp network names, not wallpaper alone or doubled labels.

### materialize vs morph

- **no source → [materialize](https://developer.apple.com/documentation/swiftui/glasseffecttransition/materialize).** after reveal, ramp lens displacement, highlights, rim, shadow and veil from zero to full, not window opacity ([219 2:55](https://developer.apple.com/videos/play/wwdc2025/219/?time=175)). keep attached seams black. fade only ink, scale .97→1. reverse on close, drop input immediately, retain texture and loader until settled. on timeout show the black fallback directly.
- **same source → [matched geometry](https://developer.apple.com/documentation/swiftui/glasseffecttransition/matchedgeometry).** keep [stable IDs](https://developer.apple.com/documentation/swiftui/view/glasseffectid(_:in:)) in one [container](https://developer.apple.com/documentation/swiftui/glasseffectcontainer#overview) ([323 20:35](https://developer.apple.com/videos/play/wwdc2025/323/?time=1235)). expand/collapse and [button → popover, 284 13:39](https://developer.apple.com/videos/play/wwdc2025/284/?time=819): one [rounded distance field](https://github.com/lzq20121022-tech/the-best-liquid-glass/blob/6ee84fc6a8c502cb475faae43d58e42e089738d5/js/app.js#L769-L772), interpolate x/y/w/h and four radii by spring `m`, cap at half the short side. ramp picker blur with `m`; no second rim.
- reuse [springStep](../primitives/knob.ts:26), `ω=2π/.46`, `ζ=.76` ([reference](https://github.com/lzq20121022-tech/the-best-liquid-glass/blob/6ee84fc6a8c502cb475faae43d58e42e089738d5/js/app.js#L369), [units](https://github.com/lzq20121022-tech/the-best-liquid-glass/blob/6ee84fc6a8c502cb475faae43d58e42e089738d5/js/app.js#L27-L38)); start materialization at `ω=22`, `ζ=1`. retarget with current velocity. clamp optical progress to `[0,1]`.
- [separate sprites](https://github.com/lzq20121022-tech/the-best-liquid-glass/blob/6ee84fc6a8c502cb475faae43d58e42e089738d5/js/app.js#L1381-L1387): lay out each endpoint once, clip to moving shape. crossfade by `a=S((m−.25)/.5)`; old ink opacity `1−a`, scale `1−.04a`, y `−4a`; new `a`, `.96+.04a`, `4(1−a)` about fixed anchors. no text reflow or refraction. [reduced motion](https://developer.apple.com/design/human-interface-guidelines/motion#Best-practices): snap, skip scroll transforms, retain count and edge hints.

I THINK(?) the [extra textures](https://doc.qt.io/qt-6/qml-qtquick-shadereffectsource.html) and a stale frame on rapid slot handoff are the main risks. profile a fast flick and picker reversal at 1.5×; check for ghosts over moving video. shrink blur buffers before trading away input accuracy.
