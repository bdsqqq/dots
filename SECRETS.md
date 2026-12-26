# secrets management with sops-nix

encrypted secrets that live in git. private keys stay on their machines;
encrypted files get committed.

## how it works

- **every recipient is post-quantum** (`age1pq1…`). a machine's recipient is
  derived from the ssh key it already has; nothing else is stored.
  [modules/secrets/README.md](modules/secrets/README.md) has the scheme, the
  threat model, and what it does not protect.
- **public keys** are in `.sops.yaml`, with one rule per set of files
- **encrypted secrets** have one stable domain owner
- **owner files** are adjacent `credential.nix` and `secrets.yaml` files
- **consumers** import the owner and set its `credential.required` option
- **runtime** decryption happens in each host's activation, with the identity
  derived from that host's ssh key
- **`checks.sops-recipients`** fails CI when a file has a classical recipient,
  differs from its rule, or is installed by a host that cannot decrypt it

## daily usage

**edit secrets**: `sops modules/<feature>/secrets.yaml`

this works in any shell on a machine that holds the owner's `~/.ssh/id_ed25519`:
hosts set `SOPS_AGE_KEY_CMD`, and sops derives the identity from that key each
time. there is no age key file to create, back up or export.

**view encrypted**: `cat modules/<feature>/secrets.yaml` (ciphertext)

**check a machine**: `ssh-to-age-pq check` from the repo root says whether the
machine's key is in `.sops.yaml` and decrypts every file encrypted to it.

## new machines, lost keys

a machine that holds the owner's ssh key needs no change to `.sops.yaml`. a
machine with its own key, a replaced key and a lost key are covered in
[modules/secrets/README.md](modules/secrets/README.md#working-with-secrets).

back up `~/.ssh/id_ed25519`. the age identity is derived from it and exists
nowhere else.

## fallback behavior

fallbacks are consumer-specific. the declared `sopsFile` must exist during nix
evaluation. pi's shell wiring preserves an existing environment value when its
runtime secret file is unreadable; do not assume other modules do the same.

### temporary runtime override

```bash
export PARALLEL_API_KEY="temp-key"
```

this bypasses declarative secret management for the current process only.

## what gets committed

```
.sops.yaml                       ✓ (public keys)
modules/<feature>/secrets.yaml   ✓ (encrypted)
modules/<feature>/credential.nix ✓ (stable owner and declaration)
modules/<consumer>/*.nix         ✓ (owner import and requirement)
~/.ssh/id_ed25519                ✗ (NEVER)
```

## security notes

- a file's contents are protected from the commit that made it post-quantum
  onward. values committed earlier under classical recipients stay exposed in
  git history until the credential is rotated at its provider
- secrets become individual files in `/run/secrets/`
- each is readable only by the owner its declaration names

## troubleshooting

**"failed to decrypt" / "no identity matched"**

- `echo "$SOPS_AGE_KEY_CMD"` should print a `ssh-to-age-pq identity` command.
  if it is empty, open a new shell: the host sets it at login
- `ssh-to-age-pq check` says whether this machine's key is a recipient
- a file that is not encrypted to this machine has to be re-encrypted from one
  that can read it: `sops updatekeys modules/<feature>/secrets.yaml`

**"no such file: secrets.yaml"**

run the command from the repository root and verify the owning module's encrypted
file exists.

## adding secrets

1. choose the domain that owns the credential. ownership does not change when
   the credential gains another consumer.
2. create or edit the owner's adjacent `secrets.yaml` with `sops`.
3. declare it in the owner's `credential.nix`, gated by a requirement option:
   ```nix
   options.my.feature.credential.required =
     lib.mkEnableOption "the feature credential";

   config = lib.mkIf config.my.feature.credential.required {
     sops.secrets.new_secret = {
       sopsFile = ./secrets.yaml;
       owner = "bdsqqq";
       mode = "0400";
     };
   };
   ```
4. each consumer imports `credential.nix`, sets the requirement when enabled,
   and uses `config.sops.secrets.new_secret.path`. repeated imports are
   deduplicated by the Nix module system.
5. avoid copying plaintext into Nix options or the store. pass the runtime file
   directly where possible; use process-local environment adaptation only when
   the consumer API requires a value.
6. if a machine with its own key installs the secret, add that machine to
   the file's rule in `.sops.yaml` and run `sops updatekeys <file>`.
7. run the ownership, host-closure and recipient checks before rebuilding:
   ```bash
   nix build .#checks.aarch64-darwin.credential-ownership
   nix build .#checks.aarch64-darwin.credential-host-closures
   nix build .#checks.aarch64-darwin.sops-recipients
   ```

retained future credentials may remain encrypted beside their owner while their
requirement stays false. `modules/secrets/default.nix` is infrastructure only;
it tells sops how to derive each machine's identity and does not own credentials.

new integration owners may default to an adjacent encrypted file only when it
exists; absent credentials are not replaced with fake encrypted placeholders.
enabling the integration must then require an explicit valid source. provisioning
assertions do not prove a remote grant: use its bounded readiness command from
the actual execution context. mutable refresh tokens and paired-device databases
stay native-owned; activation must not restore an older copy over them.

## automation credentials

automation age keys must be path-scoped in `.sops.yaml` and post-quantum
(`age-keygen -pq`). the Cloudflare workflows receive `CLOUDFLARE_SOPS_AGE_KEY`
from Depot CI secrets; its recipient can decrypt only `modules/cloudflare/control-plane/secrets.yaml`,
and host and personal credential files exclude it.

## refs

- [sops-nix](https://github.com/Mic92/sops-nix)
- [age](https://github.com/FiloSottile/age)
