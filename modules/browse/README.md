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
- remote agents (`browse set hostname 0.0.0.0`) are not configured here. when
  used, cross-host reach is enforced by the tailnet policy
  (`tailscale/policy.hujson`), not by a host firewall: owner devices reach each
  other, members reach only their own devices, and headless `tag:service-host`
  machines may reach owner devices only on 5252 and 22000. `0.0.0.0` also binds
  the LAN, which the policy does not cover; keep the relay on loopback unless a
  remote agent needs it.

## verify

```sh
browse status
browse tools
```
