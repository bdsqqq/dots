---
name: catch-up
description: Trigger this if the user says 'catch up' or 'catch me up' about a thread or the work in it. Not for catching up on news, docs, or a codebase the thread did not touch.
---

# catch up

the user has forgotten what this thread is and what state its work is in.
map the thread and every thread it spawned, find the real status of each
piece of work, and report it so they can decide in 15 seconds.

read-only by default: no rebase, no push, no closing, no archiving, no
stopping processes. recommend; the user acts.

## 1. map the tree

this thread is the root. find its children, then theirs, until a level has
none. subagents that ran inline appear as tool calls in the parent's
transcript; they are nodes too.

- T3 Code: `t3_thread_list` with `includeSubagents`, following
  `parentThreadId`; read a node with `t3_thread_read`.
- Amp: `amp threads search "parent:<id>" --json` per node; read a node with
  `amp threads markdown <id>`.

if the harness does not tell you this thread's id, ask for the thread URL.
do not guess one.

for each node, read what it was asked and how it ended first. read the
middle only when those two do not settle its status.

## 2. find the status of each piece of work

a thread saying "PR opened, all green" is a claim from the past. check what
is true now:

- PR: open, merged, or closed; CI and review state.
- branch or worktree: does it exist, is it ahead of the default branch, are
  there uncommitted edits?
- the problem: does it still exist on the default branch, or did something
  else fix, remove, or replace it?
- anything the thread started and may have left running.

a node with no code gets the same question: was it answered or decided, and
does that still hold?

give each node one status:

- `landed`: merged or answered, confirmed live.
- `in flight`: open PR, or unmerged work that still applies.
- `stalled`: stopped before finishing; needs someone.
- `dead`: replaced, fixed elsewhere, or no longer wanted.
- `unknown`: could not check. say what blocked the check.

## 3. report

the tree first, one line per node, status then evidence. show only open
work: every `in flight`, `stalled`, `dead`, and `unknown` node, plus the
parents needed to place it. fold `landed` leaves into a count on their
parent.

```
checkout latency investigation              in flight  (+1 landed)
├─ implement: cache tax lookups             in flight  PR #412 open, CI red, 9 days behind main (+1 landed)
└─ implement: batch the calls               dead       #398 merged the same fix on Dec 3
```

if everything landed, say so in one line and skip the tree.

then four lines:

- **what this is:** the problem and why it still matters, or that it no
  longer does.
- **where it's at:** what landed, what is open, what changed around it.
- **what's left:** 1–3 real blockers or remaining pieces.
- **next step:** one action or one decision, recommendation first.

no commit logs, no play-by-play.

## acting

only when the user says so with the request, e.g. "catch up, handle it
yourself" or "catch up, act yourself". then, after the report:

- `dead` work: close this tree's own PRs and issues with a one-line reason,
  stop what the tree started, archive its threads.
- `in flight` work: bring it up to date with `modernize`.

even then: never merge, never close someone else's PR or issue, and stop a
process only by a handle the thread recorded (task id, PID after checking
its command line), never by port, name, or pattern. leave `stalled` and
`unknown` nodes alone and say why.

## source

the stale-work check and the four-line summary come from theo's
[catch-up skill](https://github.com/t3dotgg/tstack/blob/main/skills/catch-up/SKILL.md).
