---
name: sol-loop
description: Use when the user says "sol loop".
---

# sol-loop

Have a flagship model from the other lab review your code in a loop before (or
after) opening a PR. The name is historical; the reviewer is no longer GPT Sol.

Make the smallest possible changes to satisfy the reviewer. Push back on scope
creep. If the PR size starts to grow meaningfully from review changes, stop
immediately.

## Reviewer

If you are a Claude model, use the latest GPT Astra. If you are a GPT model,
use the latest Claude Opus. Otherwise use Claude Opus. The user can name
another model. Run it at high effort when exposed, via `delegate_task` with
`role: "review"` in T3 Code, or a native subagent on that model outside T3.
One reviewer at a time; it must not start subagents.

## Budget

- One round by default.
- A second only if round 1 found a risk to privacy, data, or something
  irreversible.
- A third only to test a new, specific failure you can name. More only if the
  user asks.
- Stop early if a round only has nits, or if your edits are only docs,
  comments, formatting, or deleting redundant tests.

## 1. Scope

Check `git status --short` and keep unrelated changes out of scope (stop and
ask if they overlap). Find the base commit (`git merge-base HEAD
origin/<base-branch>` after `git fetch origin`, or `HEAD` for uncommitted work
only). Run the relevant checks before sending for review.

## 2. Review brief

Send this brief in round 1:

```
Review only. Do not edit, commit, push, comment on PRs, or start subagents.
Repo: <abs path>
Base: <sha> (diff with `git diff <base> [-- <paths>]`, plus untracked files in `git status --short`)
Intent: <1-2 sentences>
Out of scope: <scope>
Checks: <results; note missing or pre-failing>

Read surrounding code. Find real bugs, broken callers, or mismatches with intent.
Skip style unless it hides a bug. Favor the smallest change.
Flag unneeded code, guards, or low-value tests (say whether to delete, trim, or fold).
Do not ask for tests on rare edge cases, UI polish, or nits. Only ask for a test if you name the realistic regression and why existing checks miss it.

Vet each finding against the code before reporting it.
Say who would hit each finding and how, in normal use.
Severity: blocker (breaks the build, the intent, or normal use, or risks privacy, data, or something irreversible), should (real but uncommon), nit (everything else).
Reply format:
VERDICT: APPROVE or CHANGES
S1 [blocker|should|nit] <file>:<line> <issue>. Fix: <suggestion>
```

## 3. Handle findings

Verify each finding and its severity yourself. Rare edge cases, other paths,
or bare "add a test" asks are nits no matter how they are labeled, unless they
risk privacy, data, or something irreversible.

- **Blocker:** Make the smallest fix (prefer deleting or narrowing code over
  adding helpers, caches, or options) and prove it works. Keep a permanent test
  only if it clears the repo's testing bar.
- **Should:** Fix it only if the fix is smaller than explaining it. Otherwise
  list it as a follow-up.
- **Disagree:** Reply with concrete evidence (`file:line`, test, or output).
- **Nit or out of scope:** Decline in one line and note it as a follow-up.

Re-run checks and `git diff --shortstat <base>`. If the PR grew meaningfully
from review changes, stop immediately and check with the user before doing more.

## 4. Follow-up rounds

Run another round only when the budget above allows it. Otherwise prove the
fixes with checks.

Send a fresh review task (or follow up the saved subagent) with the original
brief, what you fixed or disputed (with evidence), and the diff since the last
round. Ask the reviewer to check only open findings and changed code, and mark
each old ID as `resolved` or `still open: <reason>`.

## 5. Finish

- **Approved:** No open blockers on the current diff, and every open `should` is
  listed as a follow-up.
- **Stuck or out of rounds:** Summarize both sides in 2-3 lines each and let
  the user decide. Hitting the round limit is not approval.

Do not push during the loop. Push after approval only if asked. When pushing to
a PR, add above the model blurb:

`Reviewed with sol-loop: <N> rounds with <model display name>. Verdict: approved.`

Summarize: rounds, model used, diff size before/after, what changed, declined
findings, and whether you pushed.
