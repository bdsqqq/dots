# browse

[browse](https://opencode.ai/browse) lets agents drive the user's own Helium
through an extension. imported explicitly by the three Mac hosts and gated on
`headMode == "graphical"`, so headless hosts never get it. importing it on a
Linux GUI host seeds the same installer; the extension there is unverified.

## wiring

- `default.nix` seeds `~/.local/bin/browse` with the official installer
  (`--no-setup`) only when it is missing. the binary self-updates from the
  stable channel, so nix never pins or overwrites it. a failed download warns
  and does not fail activation; catch up by hand:

  ```sh
  curl -fsSL https://opencode.ai/browse/install | bash -s -- --no-setup
  ```

- the MCP entry lives in [`../pi/mcp.json`](../pi/mcp.json), linked live to
  `~/.pi/agent/mcp.json` by the pi module. that file is shared by every pi host,
  so hosts without browse (Linux today) list the entry as failed and skip it;
  other servers are unaffected. the command uses `~/` because pi expands it
  per user.
- `SKILL.md` is exposed through the shared skill discovery path.

## manual, native state

nothing here is pairing or browser state; these stay with the user:

- pairing: run `browse install` once per machine (or `browse pair` for a
  one-time code valid 10 minutes) and finish in the extension options.
- browser name: set on the extension options page, stored in the browser
  profile. the extension builds `<name>-<host>`; `helium--mbp-m2` uses two
  dashes on purpose because the host name already contains one. the relay's
  `~/.local/share/browse/browsers.json` only mirrors it and is overwritten.
- behavior settings (window, grouping, idleMinutes, humanInput,
  handoffNotifications) live in the extension; `browse settings` reads them.
- remote agents are not configured: the relay listens on `127.0.0.1:19988`, so
  no other machine can reach it. see below before changing that.

## cross-host access (not enabled)

the relay runs where the agent runs; the browser's extension dials it. browse
accepts only two bind settings, `127.0.0.1` and `0.0.0.0`
(`browse set hostname`); it cannot bind the tailnet address alone.

measured with a throwaway relay on `mbp-m2` bound to `0.0.0.0` (a separate
port and HOME; the real relay was not touched):

| from | result | why |
|---|---|---|
| `mbp-m5`, `lgo-z2e` | reached | owner devices; the policy's owner grant covers every port |
| `htz-relay` | reached | headless, but enrolled as an owner device, not tagged |
| `mmn-m4` | dropped | a GUI Mac, but tagged `tag:service-host` |
| `htz-lab`, `htz-xfs-lab` | dropped | tagged `tag:service-host` |
| `mbp-m2`'s own LAN address | reached | `0.0.0.0` includes the LAN interface |

so today's tailnet policy (`modules/tailscale/tailnet/policy.hujson`) does not draw the line at
"machines i own and can see": it admits a cloud host and excludes a Mac mini.
it also cannot cover the LAN, where the macOS application firewall permits
incoming connections to `browse` and only browse's pairing code and token
remain; browse itself warns that the connection is not encrypted. reachability
from a second LAN device was not tested.

before enabling this, decide how to keep it tailnet-only (a pf rule like
`modules/tailscale`'s SSH anchor, or publishing the loopback port through
Tailscale) and which hosts the policy should admit. neither is done here.

## verify

```sh
browse status
browse tools
```
