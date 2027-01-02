# pi submodule conventions

scope: `modules/pi`

## goals

ranked. when two pull against each other, the higher one wins. a brief for a
subagent names the goal its work serves.

1. **pi-native and portable.** tools are real pi tools we can take with us.
   no layer that only works inside one client or harness.
2. **we own the sessions.** they are stored locally, complete, in a format we
   can read, study and analyze ourselves. they are the source of truth for
   what an agent did and why something failed. nothing we need lives only on
   someone else's server. a copy elsewhere is derived, never the original.
3. **clients are replaceable.** T3 is how Igor works now, because it drives
   sessions across the fleet from a phone. that is the requirement; T3 is the
   current answer. the pi terminal is for fixing things, so it has to work.
4. **the least code that still fits the design intent.** the intent is in the
   skills: `designing-invocable-operations` (one implementation, thin
   adapters, composable), `designing-progressive-apis` (useful defaults, room
   for caller control), `composing-data-driven-ui` (data-backed pieces that
   work outside their original shell) and `emitting-context-rich-events`. cut
   what nothing uses; simplify what stays without losing a design choice.

## bars

every change passes these:

- no visible change in the terminal unless Igor approved it.
- nothing in use is removed. measure use from session files across hosts
  first, not from one machine.
- a host that is halfway through an update keeps working.
- typecheck, build and tests pass.

## commits

- include the submodule in commit scopes.
- format: `<type>(pi/<scope>): <summary>`
- examples:
  - `feat(pi/code-review): add schema-based startup gating`
  - `test(pi/e2e): add config-gating smoke coverage`
  - `docs(pi/skills): add config-gating hotspot workflow`

## history

- preserve true history.
- prefer small in-tree commits over squashy cleanup.
- stage only files for the current slice.
- ignore unrelated `*.sync-conflict-*` junk unless the task is explicitly about them.

## tests

- **everything inline** — use `if (import.meta.vitest) { ... }` blocks at the bottom of source files. no `__tests__/` directories. one exception: the tool row rule tests are in `packages/core/box-format/tool-rows.test.ts`, because they span several packages.
- **run vitest via scripts** — use `pnpm run test` (or `pnpm exec vitest run ...` for targeted files).
- **test outcomes, not implementation** — "prompt appears in editor" not "sendUserMessage was called".
- **only mock boundaries** — file system, network, LLM. never mock the system under test.
- **thin wrappers don't need execution tests** — sub-agents that just call `piSpawn` have no meaningful unit tests. their value is prompt quality, which is an eval, not a unit test.
- **TUI components**: mock theme to strip ANSI (`fg: (_, text) => text`), assert on `render(width)` output.
- **export internals for testing**, but don't advertise in package.json exports.

**what to test inline:**

- string transformations
- type guards / validators
- parsing / data extraction
- pure utility functions
- extension registration (with minimal tracking mocks)

**what NOT to test:**

- "was piSpawn called with correct args" — that's testing piSpawn's contract
- string interpolation / template assembly — trivial
- config pass-through — just data

verify with:

- `pnpm exec tsc -p tsconfig.build.json --noEmit`
- `pnpm run test`

tool-schema changes must exercise the provider request builder, not just
TypeBox validation or registration. run the `packages/core/prompt-patch`
tests; after building, set `PI_TEST_BUILT_TOOLS=1` to also compare source and
built registries. with authorization for an existing Codex OAuth request,
`node packages/core/prompt-patch/check-codex-tools.ts --live` checks actual provider acceptance
(`--built` checks dist). it disables tool execution and sends no session history.
an SDK dependency patch requires restarting pi; `/reload` only reloads extensions.

## style

- smallest viable diff.
- copy proven patterns from nearby adopters before inventing a new shape.
- prefer sdk/session-level probes when startup registration needs stronger proof than local spies.
