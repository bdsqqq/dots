# git-align

syncthing carries files between hosts but not `.git`. so on every host except
the one that committed, HEAD stays behind and published changes look like local
edits. the auto-upgrade doesn't help: it builds from github and never touches a
checkout.

`git-align` does the usual manual fix, `git fetch` and `git reset --mixed
origin/main`, when it is safe. it moves the branch and index only. it never
writes, deletes or restores a working file, and never commits or pushes.

run `git-align` to do every synced repository now, `git-align --dry-run` to see
what it would do, or `git-align PATH` for one repository.

## what it decides

for each file that changed between HEAD and the published branch:

| on disk | meaning | effect |
|---|---|---|
| the target's version | arrived | none |
| an older published version | syncthing hasn't delivered it | wait |
| anything else | an unpublished edit | stays, as a change against the new HEAD |

files that didn't change upstream are never looked at, so editing them can't
hold anything back. if only some commits have arrived, the branch moves to the
newest one that has.

it leaves the repository alone and says why when something is staged, a git
command or merge is in progress, or HEAD has commits that were never published.

**rewritten history.** commits count as published if `origin/main` ever pointed
at them, which git's reflog for that ref remembers. failing that, a commit counts
if the same patch is on `origin/main` now and this branch was never at its
current tip. a merge has no patch, so without the reflog it blocks. a force-push
is then followed like any other change, and the old HEAD stays reachable at
`refs/git-align/<commit>`.

**if it is interrupted.** it holds git's index lock while it works, so other git
commands wait or refuse. a run that is killed leaves the lock and a note in
`.git/git-align.json`, and the next run finishes or undoes the move.

## which repositories

any checkout inside a synced folder, on whatever branch it is on, using that
branch's own upstream. there is nothing to register: syncthing's index says
which directories are synced. a repository whose files arrive on a host that
has no `.git` for it still needs a clone there, because files alone don't say
where they came from. shallow and sparse checkouts are skipped.

## limits

- **something has to write the files first.** a PR merged on github, or a pin
  bumped by [app-pins](../../app-pins/README.md), changes no host's files until
  one host runs `git pull`. until then every host reports `waiting`.
- **putting a file back to an older published version looks undelivered,** so
  it waits until that revert is committed or edited further.
- hosts without syncthing (htz-lab, htz-xfs-lab) aren't covered. their upgrade
  fast-forwards the checkout, and stops at a rewritten history.

## why hourly

publishing doesn't change files, so syncthing has no event for it and something
has to ask the remote. hourly matches the auto-upgrade, so a host's system and
its git history move at about the same pace.

checks: `node --experimental-strip-types --test modules/syncthing/git-align/*.test.ts`
and `(cd modules/pi && pnpm exec tsc -p ../syncthing/git-align/tsconfig.json)`.
