# post-quantum sops recipients from the ssh key a machine already has

**status: the tooling and host wiring exist; no real secret is protected yet.**
every machine can derive a post-quantum age identity from the ssh key sops-nix
already uses, and sops is told how to get it. one non-secret canary file is
encrypted to post-quantum recipients only. every real secrets file still has
classical recipients, and stays exposed to "harvest now, decrypt later" until
the [cutover](#cutover) is done for it, including rotating the credential.

`ssh-to-age-pq status` prints the current state of every file.

## why

sops-nix turns each machine's ed25519 ssh key into an age identity with the
`ssh-to-age` conversion. that identity is an X25519 key built from the
ed25519 *scalar*. the scalar can be computed from the public key by a large
quantum computer, and the public keys are in `.sops.yaml` in a public repo.
so everything committed here can be recorded today and decrypted once such a
machine exists.

the ssh key file also holds the 32-byte *seed* the scalar is made from
(`scalar = clamp(SHA-512(seed)[0..32])`). the seed cannot be computed from the
public key without inverting SHA-512, which no known quantum algorithm does.
so a key derived from the seed is as secret as the key file, and one ssh key
per machine can keep decrypting everything.

## the derivation

```
identity = bech32("age-secret-key-pq-", HKDF-SHA256(salt = "", ikm = seed, info = LABEL))
LABEL    = "ssh-to-age-pq v1: ed25519 seed -> age mlkem768x25519"
```

the result is a native age `mlkem768x25519` identity (`AGE-SECRET-KEY-PQ-1…`,
age 1.3 or newer). age computes the matching `age1pq1…` recipient.

- **this is not a standardized or reviewed construction.** it rests on three
  assumptions: SHA-512 hides the seed from someone who knows the scalar,
  HKDF-SHA256 with a distinct label gives output unrelated to ed25519's own use
  of the seed, and age's hybrid ML-KEM-768 + X25519 holds.
- **`LABEL` and the KDF are frozen.** changing either gives every key a
  different identity and orphans every file encrypted to a derived recipient.
  `ssh-to-age-pq.test.ts` pins both with a known-answer vector that was
  computed outside the tool (python's `hmac`/`hashlib` and the BIP-173
  reference bech32). if that test fails, revert the change. never update the
  vector.
- only unencrypted OpenSSH ed25519 key files work. passphrase-protected keys,
  agent-held keys and hardware (`-sk`) keys never expose a seed, and the tool
  refuses them.

## where the identity lives at runtime

nowhere on disk. `modules/secrets/default.nix` sets

```
SOPS_AGE_KEY_CMD = <store path>/bin/ssh-to-age-pq identity --optional <each path in sops.age.sshKeyPaths>
```

through `sops.environment`. sops itself runs that command while decrypting and
adds what it prints to the identities it already has (the classical identity
sops-nix converts from the same ssh key, and `keys.txt` on darwin).

- **linux**: sops-nix exports it in the `setupSecrets` activation script, in
  front of `sops-install-secrets`. it runs as root at boot and on every switch.
  the same export reaches `setupSecretsForUsers` and the systemd unit if those
  are ever used.
- **darwin**: the same export sits in the `postActivation` script and in the
  `sops-install-secrets` launchd daemon that runs at boot.
- **ordering**: none needed. the key file is read at the moment of decryption,
  which is when sops-nix already reads the same file for its classical import.
- **permissions**: only the key file's own (`0600`, root for host keys).
  nothing new needs protecting.
- **failure**: a command that fails or prints nothing does not stop sops from
  using its other identities (sops collects the error and reports it only if
  decryption fails). `--optional` makes an unreadable key a warning, as
  sops-nix does for its own ssh import. so this wiring cannot break a file
  that still has a classical recipient.
- **shells**: `environment.variables` sets the same command with no path, so
  `sops` in a terminal also tries the user's `~/.ssh/id_ed25519`.

alternatives considered: a root oneshot writing the identity to a tmpfs file
for `sops.age.keyFile` needs ordering before two activation steps, a second
mechanism on darwin (no tmpfs, and `keyFile` is already `keys.txt` there), and
leaves a plaintext identity readable for the machine's whole uptime. appending
to `keys.txt` puts it on disk for good.

cost: sops runs the command once for every post-quantum stanza it tries, and
node takes about 100 ms to start. the packaged command answers classical
stanzas from bash without starting node, so today's files pay nothing.

`my.secrets.postQuantum.enable = false` on a host removes all of this. only
do that while every file the host needs still has its classical recipient.

## the tool

`ssh-to-age-pq` is one dependency-free typescript file run by node, packaged
by `ssh-to-age-pq.nix` with store paths for node, age and sops. hosts get it
in `environment.systemPackages`. anywhere else, including a machine that has
no configuration yet:

```bash
nix run github:bdsqqq/dots#ssh-to-age-pq -- recipient /etc/ssh/ssh_host_ed25519_key
```

| command | what it does |
| --- | --- |
| `identity [--optional] [keyfile…]` | print the identity. this is the `SOPS_AGE_KEY_CMD`. |
| `recipient [keyfile…]` | print the `age1pq1…` recipient to put in `.sops.yaml`. |
| `check [keyfile…]` | from the repo root: is this key's recipient in `.sops.yaml`, and does the derived identity, with no other identity available, decrypt the canary? exits non-zero and prints the line to add otherwise. |
| `status` | list every tracked sops file as `pq`, `mixed` or `classical`, from its age recipients. it does not read pgp or kms keys; this repo has none. |

`keyfile` defaults to `~/.ssh/id_ed25519`. use the path in that host's
`sops.age.sshKeyPaths`; host keys need `sudo`.

## the canary

`pq-canary.sops.yaml` is not a secret. it is encrypted to post-quantum
recipients only, so decrypting it proves a machine's derived identity works
before any real file depends on it. a test fails if it ever gains a classical
recipient.

`my.secrets.postQuantum.canary = true` installs it as `/run/secrets/pq_canary`.
that is the proof that sops-nix itself, as root, with the real key, decrypts a
post-quantum-only file on that host. enable it only after `check` passes: if
the canary cannot be decrypted, that activation installs no secrets at all
(the ones from the previous activation stay until reboot). the host's list in
`checks.credential-host-closures` (`outputs.nix`) needs `pq_canary` added too.

## what this protects, and what it does not

it protects the contents of a file against someone who records this public
repo now and gets a large quantum computer later, when **all** of these hold:

1. every recipient of the file is post-quantum (`status` says `pq`). one
   classical recipient exposes the data key, so `mixed` is as exposed as
   `classical`.
2. the file's data key was replaced with `sops rotate` after the last
   classical recipient was removed. `sops updatekeys` keeps the data key
   (verified: the value ciphertext is byte-identical afterwards), and old
   commits wrap that same key classically. `status` cannot see this.
3. the credential itself was rotated afterwards. the old value is in git
   history under classical recipients.
4. the ssh key file stays secret.

it does not protect:

- **anything already committed.** every past ciphertext in this repo, its
  forks and its clones is wrapped to classical recipients and stays
  harvestable forever. only revoking the credential at its provider helps.
- **against a stolen key file.** one file unlocks both the classical and the
  post-quantum identity of that machine.
- **ssh authentication and host verification.** ed25519 signatures stay
  classical. an attacker with a quantum computer can forge them, log in
  wherever a key is authorized, and read whatever that login can read,
  including a key file. against such an *active* attacker this scheme only
  holds until ssh authentication moves too.
- **Tailscale/WireGuard.** their key exchange is classical, so secrets that
  crossed those tunnels can be recorded and decrypted later regardless.
- **recipients that are not derived from an ssh key.** `&ci_cloudflare` is a
  standalone CI key. it would need its own `age-keygen -pq` key, stored as the
  CI secret. any file that keeps such a classical recipient stays `mixed`.

## cutover

nothing below is done yet except step 1 for `&user_bdsqqq_pq`. rotating
credentials is the owner's call. each step is safe to stop after.

**1. register each machine** (no effect on real secrets)

```bash
# on the machine
sudo ssh-to-age-pq recipient /etc/ssh/ssh_host_ed25519_key   # or: ssh-to-age-pq recipient

# where the repo can be edited: add `- &host_<name>_pq <recipient>` under
# keys: in .sops.yaml and to the canary rule, then
sops updatekeys modules/secrets/pq-canary.sops.yaml

# back on the machine, after it has the commit, from the repo root
sudo ssh-to-age-pq check /etc/ssh/ssh_host_ed25519_key
```

then, for the sops-nix proof, enable the [canary](#the-canary) on that host
and confirm `/run/secrets/pq_canary` exists after activation.

**2. add post-quantum recipients to a file** (dual recipients, no security
gain yet)

`sops updatekeys` makes a file's recipients equal to its rule, and some files
have drifted from theirs: `modules/backup/ssd-01/secrets.yaml` and
`modules/fleet-mesh/secrets.yaml` lack a host that their shared rule lists, so
a plain `updatekeys` would hand that host their contents. so, per file:

1. give the file its own exact-path rule above the shared ones, listing the
   recipients the file has now (`grep recipient <file>`), not the shared
   rule's list. this also keeps later steps from changing other files.
2. only once every machine in that list has passed step 1, add each one's
   `_pq` anchor next to its classical one.
3. run `sops updatekeys <file>` without `-y` and read the diff it prints
   before confirming: it must add the intended post-quantum recipients and
   nothing else.

commit, and let hosts converge. `status` now says `mixed`. confirm the
post-quantum path alone works for your own key:

```bash
env -i PATH="$PATH" HOME="$(mktemp -d)" SOPS_AGE_KEY_CMD="ssh-to-age-pq identity $HOME/.ssh/id_ed25519" \
  sops decrypt <file> > /dev/null && echo ok
```

**3. drop the classical recipients from that file**

start with files no host activation needs, then one single-host file, then
shared ones.

```bash
# remove the classical anchors from the file's own rule in .sops.yaml, then
sops updatekeys <file>     # read the diff: it must only remove them
sops rotate -i <file>      # new data key. updatekeys alone keeps the old one.
```

commit, let the hosts converge, and check each consumer still gets its secret
(`/run/secrets/<name>` after activation). `status` now says `pq`.

**4. rotate the credential** at its provider and store the new value with
`sops <file>`. only this value is protected. revoke the old one.

**files these steps do not cover**

- `tailscale/secrets/machines/*.yaml` have no rule in `.sops.yaml`. the
  tailscale workflow regenerates them from the recipients in
  `tailscale/machines.json`, so a manual rewrap is undone at the next
  bootstrap generation. that generator's recipient lists have to move first.
- `cloudflare/secrets.yaml` keeps `&ci_cloudflare` until CI has a
  post-quantum key of its own.
- any file whose recipients include a key that is not derived from an ssh key
  on a machine that runs this tool.

**rollback**: until step 4, `git revert` of the step's commit restores a
ciphertext with the classical recipients and the same values. a host that
cannot decrypt keeps the secrets of its previous activation until reboot, and
the previous generation still boots.

**adding a machine later**: do step 1 for it first, with `nix run` as shown
above if it has no configuration yet: its recipient under `keys:` and in the
canary rule, the canary rewrapped, and `check` passing on the machine. also
add its `ssh-to-age` recipient under `keys:` while any file it needs is still
`classical` or `mixed`. only then, for each file the machine needs, follow
step 2: an exact-path rule seeded from the file's current recipients, the new
anchors added to it, and `sops updatekeys` with its diff read, from a machine
that can already decrypt. adding the machine to a shared rule instead changes
what `updatekeys` does to every other file that rule matches. a reinstalled
machine has a new ssh key and therefore new recipients, as today.

## other consumers of age identities

- `modules/pi/packages/extensions/mymind/client.ts` builds its own identity
  list for a `sops` fallback. it now also asks `ssh-to-age-pq`.
- docs that pass `SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt` to `sops`
  keep working: sops adds the command's identity to the file's.
- `keys.txt` is not written to. `ssh-to-age` stays installed: every file
  still needs the classical identity.

## verifying a change here

```bash
node --test modules/secrets/ssh-to-age-pq.test.ts          # needs age, sops, ssh-to-age
nix build --no-link .#checks.aarch64-darwin.ssh-to-age-pq  # same tests, plus the packaged
                                                           # command and sops-install-secrets
```

the check runs the `sops-install-secrets` that hosts activate with, in user
mode, against classical, mixed and post-quantum-only files from one ssh key.
it does not run as root, mount the secrets filesystem, or read a real host
key. the canary covers those on a real host.
