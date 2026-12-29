# quickshell: goals

igor's shell for the Legion Go 2 (`lgo-z2e`): touch and controller first, usually
on top of a game, often with no keyboard and only one screen.

## what wins

when two goals conflict, the higher one wins. a finding or idea that serves none
of them goes on a follow-up list, not into the slice.

1. **never strand or expose igor.** there is always a way back to a usable
   screen by touch or buttons. nothing unmutes, records, or shows hidden
   content on its own. personal screenshots and recordings stay out of git.
2. **the main path works on the real device.** the obvious use of a control
   does what it says, with one screen, by touch, over a game. a refusal says
   why. rare cases come after this.
3. **it looks and feels right.** Apple's current iPadOS and macOS behavior is
   the reference: match the supplied reference, not a description of it.
   motion follows the finger, can be interrupted, and never snaps, flashes or
   reflows its neighbours. igor judges this, so show him early.
4. **it costs nothing at rest.** no frames, polling or captures while nothing
   changes. save work without giving up the visuals.
5. **one rule applies everywhere.** controls are verticals placed by data;
   sizes, radii and colors come from tokens. fix the rule, not the one place
   it showed.

## bars

check only the goals a change touches. say which bars you didn't run.

| goal | bar | how to check |
| --- | --- | --- |
| 1 | a change to displays, wake, power or lock has a way back that needs no keyboard | its test in `tests/`. if that can't cover it, once on the device |
| 2 | the control's main action, start to finish, on `lgo-z2e` | once, before calling a new or changed control done. ask before using the device while igor plays |
| 3 | igor has seen it next to the reference | one contact sheet or recording, BEFORE polishing edge cases |
| 4 | animations stop after the interaction, and idle CPU doesn't rise | [edge-vm](tests/edge-vm/test.py) checks that animations stop, [record-vm](tests/record-vm/test.py) measures idle CPU. for other surfaces, follow the [idle and cost rules](docs/FLUID.md#idle-and-cost-rules) |
| all | QML parses, unit tests pass and generated bundles are fresh | from this directory: `nix-shell --run 'just lint'`, then `find . -name '*.test.ts' -not -path './tests/*' -exec node --experimental-strip-types --test {} +` |

heavy builds and VMs run on a linux host, not the mac.

how to run and photograph the shell: [DEV.md](docs/DEV.md).
