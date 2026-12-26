# post-quantum sops recipients from the ssh key a machine already has

every sops file in this repo is encrypted only to post-quantum age recipients
(`age1pq1…`). a machine's recipient is derived from the one ssh key it already
uses, so there is still one key per machine and nothing new to store.
`checks.sops-recipients` fails CI if a classical recipient comes back or if a
host could not decrypt a file it installs.

this protects what is committed from now on. it does not protect anything
committed before: see [what this does not protect](#what-this-does-not-protect).

## why

sops-nix normally turns a machine's ed25519 ssh key into an age identity with
the `ssh-to-age` conversion. that identity is an X25519 key built from the
ed25519 *scalar*. a large quantum computer can compute the scalar from the
public key, and the public keys sit in `.sops.yaml` in a public repo. so
everything encrypted that way can be recorded today and decrypted once such a
machine exists ("harvest now, decrypt later").

the ssh key file also holds the 32-byte *seed* the scalar is made from
(`scalar = clamp(SHA-512(seed)[0..32])`). the seed cannot be computed from the
public key without inverting SHA-512, which no known quantum algorithm does.
so a key derived from the seed is as secret as the key file.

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
  different identity, and then no machine can decrypt anything in this repo.
  `ssh-to-age-pq.test.ts` pins both with a known-answer vector that was
  computed outside the tool (python's `hmac`/`hashlib` and the BIP-173
  reference bech32). if that test fails, revert the change. never update the
  vector.
- only unencrypted OpenSSH ed25519 key files work. passphrase-protected keys,
  agent-held keys and hardware (`-sk`) keys never expose a seed, and the tool
  refuses them.

## the keys

`.sops.yaml` lists five recipients and nothing else:

| name | derived from | who holds it |
| --- | --- | --- |
| `user_bdsqqq` | `~/.ssh/id_ed25519` of bdsqqq | the owner. mbp-m2, mbp-m5, mmn-m4 and lgo-z2e hold the same key file and decrypt as the owner. |
| `host_htz_relay` | `/home/bdsqqq/.ssh/id_ed25519` on htz-relay | htz-relay |
| `host_htz_lab` | `/etc/ssh/ssh_host_ed25519_key` on htz-lab | htz-lab (root only) |
| `host_htz_xfs_lab` | `/etc/ssh/ssh_host_ed25519_key` on htz-xfs-lab | htz-xfs-lab (root only) |
| `ci_cloudflare` | nothing: `age-keygen -pq` | the `CLOUDFLARE_SOPS_AGE_KEY` Depot CI secret. it opens `modules/cloudflare/control-plane/secrets.yaml` only. |

each host names its key with `my.secrets.recipient` in its `hosts/<name>/default.nix`.
the option has no default, so a host cannot be built without saying which key
it is.

every creation rule names exact files and lists the owner plus the machines
that read them. a `secrets.yaml` with no rule of its own falls to the last
rule and is encrypted to the owner alone.

because four machines share the owner's key, per-file scoping only limits the
three Hetzner hosts and CI. that is how the fleet was already set up, not
something this scheme adds.

## how a machine decrypts

`modules/secrets/default.nix` sets, on every host,

```
SOPS_AGE_KEY_CMD = <store path>/bin/ssh-to-age-pq identity <each path in sops.age.sshKeyPaths>
```

through `sops.environment`. sops runs that command while decrypting and uses
what it prints as its identity. the identity is never written to disk.

- **linux**: sops-nix exports it in the `setupSecrets` activation script, in
  front of `sops-install-secrets`. it runs as root at boot and on every switch.
- **darwin**: the same export is in the `postActivation` script and in the
  `sops-install-secrets` launchd daemon that runs at boot.
- **ordering**: none needed. the key file is read at the moment of decryption.
- **failure**: if the key file cannot be read, the command fails and so does
  the secret installation, with that reason in its output. nothing falls back
  to another identity, because no other identity can open these files.
- sops-nix still converts the same ssh key to a classical age identity,
  because `sops.age.sshKeyPaths` is where it learns which key to use. no file
  is encrypted to that identity. `~/.config/sops/age/keys.txt` is no longer
  read by any host.

in a shell, hosts set `SOPS_AGE_KEY_CMD=/run/current-system/sw/bin/ssh-to-age-pq identity`,
which derives from the user's own `~/.ssh/id_ed25519`. so `sops edit`, the
`tofu` wrappers and anything else that calls `sops` work for the owner with no
exports. a shell started before the host activated this needs to be reopened;
the `tofu` wrappers and the mymind extension fall back to the same command
when the variable is missing.

CI holds its own identity in `CLOUDFLARE_SOPS_AGE_KEY` and passes it to sops
as `SOPS_AGE_KEY`.

## the tool

`ssh-to-age-pq` is one dependency-free typescript file run by node, packaged
by `ssh-to-age-pq.nix` with store paths for node, age and sops. hosts have it
on `PATH`. anywhere else, including a machine with no configuration yet:

```bash
nix run github:bdsqqq/dots#ssh-to-age-pq -- recipient /etc/ssh/ssh_host_ed25519_key
```

| command | what it does |
| --- | --- |
| `identity [keyfile…]` | print the identity. this is the `SOPS_AGE_KEY_CMD`. it prints nothing if any key is unusable. |
| `recipient [keyfile…]` | print the `age1pq1…` recipient to put in `.sops.yaml`. |
| `check [keyfile…]` | from the repo root: is this key's recipient in `.sops.yaml`, and does its identity, with no other, decrypt every file encrypted to it? prints file names and no secret. |

`keyfile` defaults to `~/.ssh/id_ed25519`. use the path in that host's
`sops.age.sshKeyPaths`; host keys need `sudo`.

## the guard

`checks.sops-recipients` (`check-recipients.ts`) evaluates every host
configuration and reads every sops file in the tree. it fails when:

- a key in `.sops.yaml`, or a recipient of any file, is not `age1pq1…`;
- a file's recipients differ from its creation rule, in either direction, or
  no rule matches it;
- a file carries sops metadata other than one group of age recipients (a kms
  or pgp key, a second key group);
- a file holds sops ciphertext in a form the guard does not read: dotenv, ini,
  or yaml that is not laid out the way sops writes it. recipients are taken
  from the metadata only, so anything unusual is refused, not guessed at;
- a file that a rule covers is committed unencrypted;
- a host installs a file (`sops.secrets.*.sopsFile`) that is not encrypted to
  that host's `my.secrets.recipient`;
- the Cloudflare workflows or the owner's `tofu` wrappers could not decrypt
  the files they read. those two readers are listed by hand in `outputs.nix`.

it is the thing that keeps a change from locking a host out. `repo checks`
builds it on every pull request and on every push to `main`.

what it cannot see:

- **whether a recipient really is the machine's key.** it compares public
  strings. a host that changes `sops.age.sshKeyPaths` and keeps its
  `my.secrets.recipient` still passes. `ssh-to-age-pq check` on the machine
  proves the pairing.
- **a push straight to `main`.** hosts upgrade from `main` hourly whether or
  not its checks passed, and `main` has no required checks. a direct push that
  breaks this shows up as a failed check after the fact.
- **whether a file still decrypts.** it checks that each recipient has a
  well-formed wrapped key and that the file has its mac. it cannot tell a
  damaged key or value from a good one, or whether a file holds the content
  its consumer expects. `ssh-to-age-pq check` decrypts, and so does the
  activation.
- **whether a data key was rotated**, or whether a credential was.

## working with secrets

**edit**: `sops modules/<feature>/secrets.yaml`, on a machine that holds the
owner's key.

**add a file**: create it with `sops <path>`. a `secrets.yaml` starts
encrypted to the owner alone. if a machine with its own key has to read it,
give the file a rule above the last one in `.sops.yaml`, or add it to the rule
that already lists the right machines, then run `sops updatekeys <path>`. the
guard tells you when a host installs a file it cannot decrypt.

**give a machine access to an existing file**: add its name to that file's
rule, then `sops updatekeys <file>` for each file the rule matches. read the
diff sops prints before confirming.

**take access away**: remove the name from the rule, `sops updatekeys <file>`,
then `sops rotate -i <file>`. `updatekeys` alone keeps the data key the
removed machine could already unwrap. then rotate the credential: the machine
has had the value.

**add a machine with its own key**:

```bash
# on the machine. prints a public value.
sudo nix run github:bdsqqq/dots#ssh-to-age-pq -- recipient /etc/ssh/ssh_host_ed25519_key
```

1. add `- &host_<name> <recipient>` under `keys:` in `.sops.yaml`.
2. add `*host_<name>` to the rule of each file the machine installs, and run
   `sops updatekeys` on those files.
3. set `sops.age.sshKeyPaths` and `my.secrets.recipient = "host_<name>"` in
   its host configuration.
4. if it bootstraps from `modules/tailscale/tailnet/machines.json`, give
   `modules/tailscale/tailnet/secrets/machines/<name>.yaml` a rule of its own. the Tailscale
   workflow refuses to mint a key for a machine without one.
5. once the machine has the commit, run
   `sudo ssh-to-age-pq check /etc/ssh/ssh_host_ed25519_key` in a checkout
   there, with the path from step 3. it decrypts every file encrypted to that
   key and reports which ones fail. it also prints the name the key is listed
   under: that has to be the host's `my.secrets.recipient`. the command passes
   for any key that is in `.sops.yaml`, so a different name there means the
   host is declared as a key it does not hold.

a machine that holds the owner's key needs only step 3, with
`my.secrets.recipient = "user_bdsqqq"`.

**a machine's ssh key was replaced** (reinstall, or the key leaked): it has a
new recipient. replace the value under its name in `.sops.yaml`, run
`sops updatekeys` and then `sops rotate -i` on every file its rules match, and
rotate the credentials in those files if the old key leaked.

**replace the CI key**: `age-keygen -pq`, put the public key under
`&ci_cloudflare`, `sops updatekeys modules/cloudflare/control-plane/secrets.yaml`,
`sops rotate -i modules/cloudflare/control-plane/secrets.yaml`, and store the identity as the
`CLOUDFLARE_SOPS_AGE_KEY` Depot CI secret.

## what a deploy does, and how it fails

a host builds one revision of `github:bdsqqq/dots`. the key command, the
`sops-install-secrets` binary and every secrets file it reads come from that
one revision, so a host never runs new wiring against old files or the
reverse. the activation that installs the new files is the first thing to use
them.

- **the key file is missing or unreadable at activation**: `sops-install-secrets`
  fails and installs nothing new. secrets from the previous activation stay in
  `/run/secrets` until reboot. after a reboot they are gone until it is fixed.
- **a file is not encrypted to the host**: the same failure, for every secret
  of that activation and not only that file. the guard exists to catch this
  before it merges.
- **ssh access does not depend on any of this**, so a host in either state can
  still be reached and repaired.
- **rolling back**: reverting a commit restores the ciphertexts it changed,
  and hosts move to the reverted revision on their next upgrade. a revert
  cannot undo a credential rotated at its provider.

the first two were read from sops-nix's source and exercised with its real
installer in user mode (`checks.ssh-to-age-pq`). they were not exercised as
root on a host.

## what this protects

the contents of a file, against someone who records this public repo now and
gets a large quantum computer later, when all of these hold:

1. every recipient of the file is post-quantum. the guard enforces it.
2. the file's data key was created after its last classical recipient was
   removed. the files were rotated with `sops rotate` when the classical
   recipients were dropped.
3. the value was first committed after that point. a value that was ever
   committed under a classical recipient is covered by the next section.
4. the ssh key file stays secret.

## what this does not protect

- **anything committed before the switch.** every earlier ciphertext in this
  repo, its forks and its clones is wrapped to classical recipients, and
  rewriting history would not recall the copies. a credential whose value was
  in one of those commits is exposed to harvest-now-decrypt-later until it is
  rotated at its provider. re-encrypting a file does not rotate the credential
  inside it.
- **against a stolen key file.** it yields the machine's identity.
- **ssh authentication and host verification.** ed25519 signatures stay
  classical. an attacker with a quantum computer can forge them, log in
  wherever a key is authorized, and read whatever that login can read,
  including a key file. against such an *active* attacker this scheme holds
  only until ssh authentication moves too.
- **Tailscale/WireGuard.** their key exchange is classical, so secrets that
  crossed those tunnels can be recorded and decrypted later regardless.
- **OpenTofu state.** `modules/cloudflare/control-plane/terraform.tfstate` is encrypted by OpenTofu
  with a passphrase, not by sops.

## recovery

- **the owner's ssh key is lost**: the Hetzner hosts can still decrypt the
  files they are recipients of; the rest is gone. keep a copy of
  `~/.ssh/id_ed25519` somewhere safe. it is the only backup that matters: the
  identity is derived from it and stored nowhere.
- **a host's key is lost**: it is a reinstall. follow "a machine's ssh key was
  replaced".
- **the CI key is lost**: follow "replace the CI key". nothing else depends on
  it.

## verifying a change here

```bash
node --test modules/secrets/ssh-to-age-pq.test.ts modules/secrets/check-recipients.test.ts
nix build --no-link .#checks.aarch64-darwin.ssh-to-age-pq    # the tool, the packaged command and
                                                             # sops-nix's installer, with throwaway keys
nix build --no-link .#checks.aarch64-darwin.sops-recipients  # the guard, against every host
```

`checks.ssh-to-age-pq` runs the `sops-install-secrets` that hosts activate
with, in user mode. it does not run as root, mount the secrets filesystem, or
read a real host key.
