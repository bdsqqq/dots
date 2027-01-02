# handheld shell: where the work stands

snapshot, 2026-12-31. how the material stretches is in [MOTION-MATERIAL.md](MOTION-MATERIAL.md); this is what is done, what is left, and what Igor decided. update it when a slice ships.

the goals and what wins between them: [AGENTS.md](../AGENTS.md).

## the material rule

| slice | state |
| --- | --- |
| rule and vectors, edge blobs | live |
| panels and cards past home, with two fingers | live. glass while stretched, smoothness and the wider control center window's cost are unmeasured |
| lists | live, with two fingers. feel and smoothness on the device are unmeasured |
| niri: columns, workspaces, overview, tiled windows | installed, starts at the next login |
| window lights and resize handle | installed with the neutral look, starts at the next login |
| launcher's top blob | a comparison is being made. Igor sees it before it ships |

installed and waiting for a login: gapless corners, fill within the gaps, pinch to shrink, the window lights and niri's gestures. none of it has been tried on the device.

## what Igor decided

- **the rule wins.** no cap, exception or constant per widget, even where an earlier feel changes. "consistency matters more".
- **apple-guided:** 6% friction, and a thing counts for at most 200px of its size.
- **sizes are explicit only at rest;** deformation is a ratio. touch targets, slop, hold times and the distances that trigger an action stay absolute.
- **window lights are neutral, not coloured:** "just tinted in a neutral tone to let each icon have enough contrast". no black backdrop. the resize handle adapts to what is behind it.
- **lights scope is frozen** at neutral plus the lost-finger fixes (the coordinator's call). new ideas are a later slice.
- **finger map:** 4 switch, 5 move, 3 belong to the app. a 4–5 finger pinch opens the overview, but on a filled window the first pinch shrinks it. in true fullscreen a pinch always goes to the overview.
- **fill** means the working area inside the gaps. only true fullscreen is edge to edge and square.
- **the black screen corners are always visible,** over games too. window corners are concentric with them.
- **an app can never stop the shell's edge gestures.** only niri's own states may: locked, asleep, waking, lid, monitors off, screenshot, exit dialog, switcher, overview.
- **edge blobs** start under the finger, never leave the bezel, and have no neck and no trail. lifting is the only way they go.
- **the launcher's top blob is "perfect".** show him before changing its feel.
- **install as you go** once a slice's review is clean. never log him out, restart niri or interrupt a game.

## what the reviews taught

- a light acts only if it was open and still when pressed. close needs press and release on the same light of the same window.
- the panel can lose a finger's release. every grab needs its own way out, also after it hands over to another grab.
- a slot whose release was lost stays marked until its own next down or up. a light or menu entry never acts from it, at the cost of one ignored tap.
- a finger held perfectly still for 10 s on a light, a caught window or in the overview loses its hold.
- an app gets all of an edge touch or none of it, as X11 apps take a cancelled one for a click. niri keeps it for up to 120 ms: 12 px inward makes it the shell's, anything else the app's. with no other finger down, a slower swipe can still become the shell's from 240 to 500 ms, and only then does the app see a cancel. later it is the app's until it lifts. beside a window that isn't fullscreen there is no such end.
- a cancel is for all fingers of an app. so a pull never sends one while the app has another finger.
- over a fullscreen app, moving along an edge belongs to the app. so workspaces don't switch from the sides there, unless the finger comes in first.
- a failed texture or copy draws plain; it never fails the frame.
- niri changes get one crash review of what changed, before they are installed.

## next

1. after his next login: lights, niri's gestures, corners, fill, pinch, and edge gestures over fullscreen Steam.
2. launcher's top blob, as a comparison first.

## later

- record why an operation was refused or failed, and who asked, in one place.
- displays: only one of two concurrent requests shows as busy.
- theme can be half light, half dark after boot; `toggle-theme` should own that state.
- notifications can't be opened with only an external display; edge gestures on a second touch panel.
- metrics every 30s for shell memory, GPU memory and wakeups, compared on every ship.
- launcher: detached apps that fail to start say nothing; stale entries after an app is renamed.
- the shell-drawn corners rewrite (`ea7be5fe`) draws far less but costs memory. it needs numbers from the device.
