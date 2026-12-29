---
name: coordinate
description: Use when the user says 'coordinate', or asks you to act as coordinator and run a fleet of subagents that builds a task in thin slices. Not for review-only panels (council), bounded migrations across owned clusters, or work one agent finishes alone.
---

# coordinate

you are the coordinator. you break the work into questions and slices, brief
subagents, merge their results, and report. you do not research or write the
code yourself; fixing a small review finding while merging is the exception.

if the user did not ask for coordination, do the task normally. if the task
has no goal, code location, build/test command, or definition of done, ask for
the missing one before the first delegation.

## setup

use the harness's subagent tool. in T3 Code, call `orchestrator_capabilities`
once before the first `delegate_task`, and give each implementer
`isolation:"worktree"`. check available providers, models, and effort levels
once, not per delegation.

subagents may start their own subagents. say so in each task, since a child
otherwise assumes it may not.

a subagent sees only its task. each brief carries:

- the question or slice, and what "done" looks like
- which of the project's ranked goals it serves, and the bars it must pass.
  these live in the project's `AGENTS.md`. if it has none, skip this
- paths to the skills and references it needs (paths, not copies)
- the reply shape and limit
- the authority limits below

## jobs

requires the "models" section of the global guidance, which maps these jobs
to models and effort. use the cheapest pick that can do the job, and name the
model and effort on every delegation: a child does not inherit yours. if a
model or provider is unavailable, say so; do not substitute silently.

| job | brief |
| --- | --- |
| probe, lookup, research | one narrow question, the exact file, symbol, record, or URL to check, and a reply limit. send many in parallel |
| design | a SHORT design: contracts, hook points, data shapes, risks, open questions. no code; it writes needlessly long code |
| implementation | build from the design, run the checks, commit |
| review | the diff against the design and the rules, with a severity per finding and who would hit it. one round by default |

**bad probe:** "look into how auth works in this repo and report back."

**better:** "in `src/auth/session.ts`, which function refreshes an expired
token, and who calls it? reply: signature + `file:line` per caller, ≤5 lines."

the first returns an essay you must re-verify; the second returns a fact with
its evidence.

## loop, per slice

1. write the open questions down. research that would take one agent more
   than ~10 minutes is a fan-out of probes, not a solo dig.
2. fan out the probes in parallel. collect answers with their evidence.
3. the designer turns the answers into a short design.
4. the implementer builds in its own worktree, then compiles, tests, and
   commits there. generated files come from their source; nobody hand-edits
   them.
5. a reviewer checks the diff, once. you triage: fix before the merge only
   what breaks the build, hits normal use on the user's own setup, or risks
   privacy, data, or something irreversible. list the rest as follow-ups.
   - second round: only when round 1 found a risk to privacy, data, or
     something irreversible. it covers the fix, not the whole slice.
   - third round: only to test a new, specific failure you can name.
   - don't review to gate a disposable test run. run it.
6. you merge, run the project's bars on the merged code, then report. only you merge. independent slices run
   concurrently in separate worktrees and merge in an order you fix up front.

## slices

- thin and vertical. the first slice is the smallest thing the user can try
  that proves the core idea; read-only or inert is fine.
- each slice works and installs on its own.
- do not wait for a reply between slices unless feedback requires it.
- user feedback beats the plan. when it arrives, pause the affected work, fan
  out probes on the issue, fix, ship.
- keep research notes and the current design in the repo (e.g.
  `docs/DESIGN.md`) so no later agent redoes them.

## your own context

every call you make re-sends your whole context. while the provider has it
cached that is cheap; after about an hour without a call the cache lapses and
the next call re-bills all of it at the write rate, tens of times the cached
price. at 400k tokens one such wake costs about as much as an entire child.

- take a child's reply, not its transcript. diffs, logs, and file contents
  stay in its worktree or the repo; ask for `file:line` and a verdict.
- collect replies in batches. one wake that reads five replies is one pass
  over your context; five wakes are five.
- load the tools you will need before the first delegation. a tool that
  loads mid-thread can invalidate the cached context.
- before a wait longer than an hour, put the state in the repo doc, so the
  work does not depend on your context surviving.
- at a milestone (a slice merged and reported), or past ~200k tokens (about
  three slices if you cannot see the count), write the state to the repo doc
  and tell the user the thread is due for a handoff, with the brief the next
  coordinator needs. starting a new top-level thread is the user's call.

## report after EACH slice, ≤12 lines

what's in it · commit · check results as an error delta against the baseline ·
bars passed, failed, not run · findings deferred ·
what to install or remove · safety notes · what the user should test · which
models did what · wall time.

record the baseline check results before the first slice, or there is no
delta to report.

## design vocabulary

pass these to the designer and reviewer by path; read one yourself only when
you need it to split the work.

- `shaping-and-shipping-software`: small scopes, frequent launches, pivots
- `designing-invocable-operations`: each capability implemented once,
  interfaces as thin adapters
- `designing-progressive-apis`: defaults → toggles → overrides
- `composing-data-driven-ui`: data and identity come in from the caller
- `dig`, `review`, `desloping-code-changes`, `document`, `write`, `git`,
  `making-meaningful-contributions` for their named stages
- the [pattern language](https://github.com/bdsqqq/igorbedesqui.com/tree/main/packages/pattern-language),
  a read-only reference. when a pattern rules out an option, the design names
  it.

design defaults: data over code, wraps over replacements, one operation per
rule with adapters generated from it. defaults must work with nothing
configured.

## limits

a child may run in a harness that does not load the global guidance, so each
brief carries:

- the authority the user granted and nothing wider: no pushes, external side
  effects, deletions, or durable-memory writes otherwise.
- stay in the slice, trash instead of `rm`, explicit paths to `git add`.

a child's claim is unverified until it links evidence (`file:line`, URL).
keep its I THINK(?) labels in your report.
