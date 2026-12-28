# git-align

syncthing carries files between hosts but not `.git`. so on every host except
the one that committed, HEAD stays behind and published changes look like local
edits. the auto-upgrade doesn't help: it builds from github and never touches a
checkout.

`git-align` does the usual manual fix, `git fetch` and `git reset --mixed
origin/main`, when it is safe. it moves the branch and index only. it never
writes, deletes or restores a working file, and never commits or pushes.

run `git-align` to do every synced repository now, `git-align --dry-run` to see
what it would do, or `git-align PATH` for the repository
whose root is PATH.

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
if a commit on `origin/main` now makes exactly the same change and this branch was
never at its current tip. a merge has no such change, so without the reflog it blocks. a force-push
is then followed like any other change, and the old HEAD stays reachable at
`refs/git-align/<commit>`.

**if it is interrupted.** the index is replaced before the branch moves. a run
killed in between leaves published changes staged, which the next run recognizes
and completes. a crash in the moment it holds git's `index.lock` leaves that
file behind, as it would for any git command: the run then reports
`index_locked` until you delete it. `ref_locked` is the same for a lock left on
the branch. it never removes a lock it didn't take.

## which repositories

any checkout inside a synced folder, on whatever branch it is on, using that
branch's own upstream. there is nothing to register: it looks on disk for
checkouts, passing by directories syncthing's ignore patterns cover, then asks
syncthing's index whether each one is synced. listing the tree through
syncthing gave the same answer but took 5 to 10 seconds, at times over a
minute. repositories are fetched at the same time, at most 8 at once, because
nearly all of a run is waiting on the remote. a github remote configured for
ssh is fetched over https first, which skips about 2 seconds of ssh setup per
repository; it falls back to ssh when https fails, as it does for a private
repository on a host with no github token. a repository whose files arrive on a host that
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
