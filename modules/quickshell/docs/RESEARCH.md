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
  compiler, isn't in quickshell's closure; add `qt6.qtshadertools` explicitly
  before relying on custom shaders.

## liquid glass prior art

- the common recipe: rounded-rect distance field, shapes merged with a smooth
  minimum, a bevel profile near the edge, background offset by refraction,
  then tint + rim highlight on top.
  [the-best-liquid-glass](https://github.com/lzq20121022-tech/the-best-liquid-glass),
  [kube.io](https://kube.io/blog/liquid-glass-css-svg),
  [Telegram's Metal shader](https://github.com/TelegramMessenger/Telegram-iOS/blob/master/submodules/TelegramUI/Components/LiquidGlassShapes/Metal/LiquidGlassShapes.metal).
- merging shapes: [How shapes melt into each other](https://preetsuthar.me/writing/how-shapes-melt-into-each-other)
  (smooth min of distance fields; the blur + alpha threshold "goo" as the cheap version).
- refraction needs the pixels behind the panel. the shell can't read other
  windows, so the chosen route (option B) is niri blur behind + the shell
  drawing tint, rim and merging on top.
