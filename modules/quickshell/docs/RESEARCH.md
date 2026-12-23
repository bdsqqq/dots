# quickshell shell: research notes

findings the shell's design rests on, with where each came from, so nobody
redoes them. design decisions live in DESIGN.md.

## concentric radii: the blueprint (igorbedesqui.com, PR #78)

source: [PR #78](https://github.com/bdsqqq/igorbedesqui.com/pull/78), branch
`ariakit-tailwind-site-rewrite`. the site doesn't compute inner radii itself;
it uses `@ariakit/tailwind@0.2.10`'s `ak-frame` utility and only supplies
tokens. paths below are on that branch, or in the package's `src/output.css`
(OUT) and `readme.md` (RM).

- **tokens pair a radius with a padding per surface role**
  (`apps/web/src/routes/-main.css:92-101`): field radius-lg / 0.375rem, card
  radius-xl / 1rem, dialog radius-2xl / 1.5rem, badge infinite / 0.25rem.
  comment: "frames own surface chrome; the page grid stays square and flush".
- **derived radius** (OUT:1609):
  `max(min(0.125em, declared), max(parentRadius − (parentPadding + parentBorder + ownMargin), 0))`.
  the inset is everything between the parent's edge and the child's edge.
- **switch** (OUT:1610-1611): when the inset reaches ~1rem, the child uses its
  own declared radius instead of the derived one. the probe's own reading of
  the algebra; the package doesn't document it.
- **propagation**: each frame publishes its resolved radius, padding and border
  to its children (CSS custom properties alternating parity through container
  style queries, OUT:1607-1630). depth is unbounded.
- **opt-out**: `ak-frame-force` uses the declared radius exactly (square stages).
- **per-side padding** (px/py) is deliberately left out of the maths (RM:413-429).
- **borders**: `ak-frame-border` subtracts the parent's 1px border; page-aligned
  borders sit outside the content grid with a -1px margin, so text stays aligned.
- **cover children** (OUT:1674-1687): negative margin of the parent's padding, so
  the child's radius is the parent's minus the border; per-corner masks
  (`start`/`end`) square the corners that don't touch the parent's edge.
- **rules from earlier versions of the PR body** (2026-11-16 to 11-19): keep native
  concentric geometry only where surfaces actually nest; edges only for meaningful
  boundaries; keep list-row hover padding while text stays grid-aligned;
  check concentric corners at small and large widths.
- the session that designed it isn't readable from here (commits carry
  `Session-Id: 01a1e526-…`, no local log); the only T3 thread on the PR
  ("Take Over PR 78") settled no radius rules.

## glass: compositor blur on lgo-z2e

- **works today, no niri rule needed**: a quickshell panel that sets
  `BackgroundEffect.blurRegion: Region { item: …; radius: … }` gets niri blur
  clipped to that rounded region. checked on the device (probe screenshot,
  2026-12-16).
- **API (quickshell 0.3.2)**: `import Quickshell.Wayland`; attached
  `BackgroundEffect.blurRegion: Region` (null removes it). `Region` has `item`,
  `x/y/width/height`, `radius`, per-corner `topLeftRadius` etc., `shape`, and
  child `regions` combined with `intersection` (Combine, Subtract, Intersect,
  Xor). [docs](https://quickshell.org/docs/v0.3.0/types/Quickshell/Region)
- **xray is on by default**: blur shows the blurred wallpaper, not windows
  behind the panel, unless a niri layer-rule sets `xray false` (more expensive,
  "experimental"). [niri docs](https://niri-wm.github.io/niri/Window-Effects.html)
- **a niri layer-rule overrides client requests**: `blur false` force-disables.
  the only rule matching a quickshell namespace today is
  `quickshell-notifications` (opacity 0.95, blur true, xray false) in
  `modules/niri/home.nix`.
- **shaders**: `MultiEffect` is available (qtdeclarative 6.12). `qsb`, the shader
  compiler, isn't in quickshell's closure; `primitives/build-shaders.ts` pulls
  `qt6.qtshadertools` from the flake's nixpkgs.

## liquid glass prior art

- the common recipe: rounded-rect distance field, shapes merged with a smooth
  minimum, a bevel profile near the edge, background offset by refraction,
  then tint + rim highlight on top.
  [the-best-liquid-glass](https://github.com/lzq20121022-tech/the-best-liquid-glass),
  [kube.io](https://kube.io/blog/liquid-glass-css-svg),
  [Telegram's Metal shader](https://github.com/TelegramMessenger/Telegram-iOS/blob/master/submodules/TelegramUI/Components/LiquidGlassShapes/Metal/LiquidGlassShapes.metal).
- merging shapes: [How shapes melt into each other](https://preetsuthar.me/writing/how-shapes-melt-into-each-other)
  (smooth min of distance fields; the blur + alpha threshold "goo" as the cheap version).
- refraction needs the pixels behind the panel. the first route (option B,
  niri blur + tint) was rejected; the shell now reads a screencopy snapshot
  (below).
- **ported:** the-best-liquid-glass at
  [6ee84fc](https://github.com/lzq20121022-tech/the-best-liquid-glass/blob/6ee84fc6a8c502cb475faae43d58e42e089738d5/js/shaders.js)
  (MIT). its `noInvert` clamps the refraction at the shape's middle; off, rim
  pixels sample the far side and the edge mirrors, as on iOS (Flutter
  liquid_glass_renderer gets the same when refractionAmount > refractionHeight).

## backdrop capture on lgo-z2e (2026-12-16 probes)

- **ScreencopyView** (`Quickshell.Wayland`, 0.3.2) captures the output via
  wlr-screencopy: 1920x1200 physical for a 1280x800 logical output.
  [docs](https://quickshell.org/docs/v0.3.0/types/Quickshell.Wayland/ScreencopyView)
- **it includes the shell's own layers**: live capture under a panel feeds the
  panel back into itself. niri 26.04 can block a layer out of capture (black),
  not hide it. niri main since
  [689c1e91](https://github.com/niri-wm/niri/pull/4800) (2026-11-13) can:
  `block-out-from "screen-capture" kind="hide"` skips the layer for
  wlr-screencopy, ext-image-copy-capture and niri's screenshots, which is what
  live glass now relies on. quickshell prefers ext-image-copy-capture and, with
  `live`, asks for a frame on each paint; niri answers only on damage outside
  the hidden layers. on lgo-z2e only the shell's own captures leave them out
  ([DESIGN.md](./DESIGN.md#panels-in-recordings)).
  measured on lgo-z2e (2026-12-17, niri 1c42182 nested as a winit window,
  bar and launcher mapped live, `/proc/<pid>/stat` over 5-10s): a client
  animating under the glass costs niri ~7% and the shell ~5-9% of a core;
  when that client stops (its animation ends, or SIGSTOP) both drop to 0% and
  `WAYLAND_DEBUG` shows it commits nothing. so idle CPU after motion means a
  client still committing (damage), not a capture loop: find it with
  `WAYLAND_DEBUG=1` on the suspect, not in the glass.
- **mode changes fail the pending frame**: niri sends
  `failed(buffer_constraints)` before the new constraints when an output's
  size changes; quickshell 2b4501a aborted on it (qFatal). patched in
  [quickshell-icc-buffer-constraints.patch](../quickshell-icc-buffer-constraints.patch):
  retry on the next `done`. 30 resizes of the nested window with bar and
  launcher live: 62 retries, no abort; the unpatched build aborts within 10.
- **it only captures while its window is mapped**: with the window hidden,
  `captureFrame()` does nothing; the first frame lands ~25-45ms after mapping.
  unmapping drops the content (`hasContent` false). so: map transparent, wait
  for `hasContent`, then paint. prior art for that order:
  [sijin-xb's backdrop-blur](https://github.com/sijin-xb/dotfiles/blob/main/docs/backdrop-blur.md).
- **toggling `captureSource` null → screen while mapped crashed quickshell**
  (two runs, probe config); setting it from the window's `visible` did not.
- the capture's scene node isn't a texture provider; a `ShaderEffectSource`
  over it (`textureSize: sourceSize`, `hideSource`) is.
- **runtime**: Qt 6.12.0 (qtbase/qtdeclarative in quickshell's closure); `qsb`
  6.12.0 from nixpkgs `qt6.qtshadertools`, output byte-identical across runs.
- **cost**: one `top` 1s sample while showing: 34.8% of one core (capture +
  first frames); 0.0% while it sits shown and after.
