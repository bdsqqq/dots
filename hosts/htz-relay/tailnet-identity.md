# htz-relay tailnet identity

htz-relay should be a `tag:service-host` node, like htz-lab and htz-xfs-lab.
until it is retagged, it stays owned by the owner's user account. the owner
grant (`autogroup:owner` -> `autogroup:owner`, all ports) then lets it reach
every personal device on every port. tagged service hosts get only 5252 and
22000 on owner devices, plus explicit grants such as mmn-m4:8317.

## how it drifted

- 3515617e meant to tag the relay `tag:ssh-accept` via `tailscale set
  --advertise-tags`. b746165d moved that flag into `extraUpFlags` to keep
  activation working.
- `tailscaled-autoconnect` runs `tailscale up` only when the node needs login.
  the relay was already enrolled, so the tag never applied. the node reports
  `Tags: null` and `AdvertiseTags: null`.
- 14820e50 then disabled Tailscale SSH (`--ssh=false`). that removed the only
  reason for `tag:ssh-accept`, which also keeps full owner-device reach.

## what the repo declares

- `modules/tailscale/tailnet/machines.json` lists htz-relay with `tag:service-host`.
- on push to main, the `sync Tailscale policy` workflow mints a single-use,
  preauthorized, 7-day `tag:service-host` key. it encrypts the key by the
  file's rule in `.sops.yaml`, to the owner and to `host_htz_relay`, the
  recipient derived from `/home/bdsqqq/.ssh/id_ed25519`, the key sops reads on
  this host. it commits `modules/tailscale/tailnet/secrets/machines/htz-relay.yaml`.
- the stale `--advertise-tags=tag:ssh-accept` up flag is gone. a tag-scoped
  key rejects or conflicts with a different advertised tag.
  `modules/tailscale/default.test.nix` rejects advertised tags in up flags.
- not yet declared: the relay still reads `tailscale_auth_key` from the shared
  `modules/tailscale/secrets.yaml`. after the workflow commits the machine
  secret, switch to it as htz-lab does (see [follow-up](#follow-up-wiring)).
  until then, a re-enrollment from scratch joins as an owned node again.

## retag (recommended: in place, no re-enrollment)

needs the admin console or an API token with device write scope. nothing is
copied or logged out on the host.

1. snapshot the current state from an owner device:

   ```bash
   tailscale status --json | jq '.Peer[] | select(.HostName == "htz-relay") | {TailscaleIPs, Tags, UserID}'
   ssh htz-relay "timeout 6 bash -c 'exec 3<>/dev/tcp/100.87.59.1/19988'; echo exit=\$?"
   ```

   before the retag, the probe returns quickly: it connects, or fails with
   `Connection refused` if nothing listens. it does not time out.

2. merge the change. confirm the `sync Tailscale policy` run applied the policy,
   including its `tests`, and committed `modules/tailscale/tailnet/secrets/machines/htz-relay.yaml`.

3. admin console -> Machines -> htz-relay -> ... -> Edit ACL tags -> add
   `tag:service-host` -> save. the API equivalent is
   `POST /api/v2/device/<deviceId>/tags` with `{"tags": ["tag:service-host"]}`.
   per Tailscale's tags docs, this does not need re-authentication and removes
   the user identity. key expiry does not change; it is already disabled.

4. [verify](#verify).

expected disruption: none planned. connections that the new policy no longer
allows stop when peers receive the new netmap.

## retag by re-enrollment (fallback)

use this only if in-place tagging is unavailable. it needs the
[follow-up wiring](#follow-up-wiring) deployed on the relay. the minted key
must be unused and less than 7 days old; otherwise bump `bootstrapGeneration`
and wait for the workflow. per Tailscale's tags docs, re-authenticating with a
tagged key generates a new node key and keeps the Tailscale IP.

```bash
ssh htz-relay 'sudo systemd-run --unit=tailscale-retag --collect \
  tailscale up --force-reauth --auth-key=file:/run/secrets/tailscale_auth_key \
  --netfilter-mode=off --operator=bdsqqq --ssh=false --accept-dns=false --shields-up=false'
```

`systemd-run` keeps the command alive when the SSH session drops during
re-auth. reconnect after about 30 seconds. if the key is rejected, the node can
stay logged out with no tailnet SSH. public SSH is closed (dde937c1), so
recovery needs the Hetzner web console. this risk is why in-place tagging is
preferred.

## verify

```bash
# identity: tag present, addresses unchanged
tailscale status --json | jq '.Peer[] | select(.HostName == "htz-relay") | {TailscaleIPs, Tags}'
# expect Tags ["tag:service-host"], TailscaleIPs ["100.67.59.10", "fd7a:115c:a1e0::af35:3b0a"]

# owner -> relay administration still works (OpenSSH over the tailnet)
ssh htz-relay true

# relay -> mbp-m2 non-service ports are dropped: exit=124 after ~6s, no "Connection refused"
ssh htz-relay "timeout 6 bash -c 'exec 3<>/dev/tcp/100.87.59.1/19988'; echo exit=\$?"
ssh htz-relay "timeout 6 bash -c 'exec 3<>/dev/tcp/100.87.59.1/22'; echo exit=\$?"

# relay -> granted ports still work
ssh htz-relay "timeout 6 bash -c 'exec 3<>/dev/tcp/100.87.59.1/22000'; echo exit=\$?"   # syncthing: exit=0
ssh htz-relay "timeout 6 bash -c 'exec 3<>/dev/tcp/100.99.140.27/8317'; echo exit=\$?"  # inference broker: exit=0
ssh htz-relay 'curl -fsS -o /dev/null -w "%{http_code}\n" http://mmn-m4:5252/manifest.json'  # incidents manifest

# samba binds to the pinned tailnet addresses
ssh htz-relay "ss -Hltn 'sport = :445'"
```

if the Tailscale IP changed, update `hosts.htz-relay` in
`modules/tailscale/tailnet/policy.hujson` and samba `interfaces` in `default.nix`; both pin
`100.67.59.10`. after the next `nixos-upgrade` activation, recheck that the
tag is still present.

## rollback

- functional, no host access: Edit ACL tags -> replace `tag:service-host` with
  `tag:ssh-accept`. that tag keeps all-port reach to and from owner devices
  and owner service access. the console cannot remove every tag from a device.
- full, back to user ownership: interactive user login on the host, which
  removes all tags. the node is offline until login completes, so run this
  from the Hetzner web console:
  `tailscale up --force-reauth --advertise-tags= --netfilter-mode=off --operator=bdsqqq --ssh=false --accept-dns=false --shields-up=false`,
  then open the printed URL as the owner. the docs show `--advertise-tags=`
  with `tailscale login`, not this exact combination; confirm the tags clear.
- repo: revert the change. a minted bootstrap key is not revoked by the
  revert. delete `dots-machine-htz-relay-bootstrap-1` under Settings -> Keys if
  it is unused.

## follow-up wiring

after `modules/tailscale/tailnet/secrets/machines/htz-relay.yaml` exists on main, point the
relay at it as htz-lab does:

```nix
sops.secrets.tailscale_auth_key = {
  sopsFile = ../../modules/tailscale/tailnet/secrets/machines/htz-relay.yaml;
  key = "authKey";
  mode = "0400";
};
services.tailscale.authKeyFile = config.sops.secrets.tailscale_auth_key.path;
# and drop `my.tailscale.credential.required = true;`
```

the same follow-up can add a policy test with `"src": "htz-relay"` that denies
`mbp-m2:22` and `mbp-m2:19988`. Tailscale's docs don't say whether a host-alias
test source uses the device's live identity or only IP rules. such a test is
safe to add only after the retag. it may also pass vacuously.
