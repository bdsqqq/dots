---
name: browse
description: "Drive the user's real Helium browser (logins, extensions, open tabs) through the browse MCP server or CLI. Use when a task needs the user's signed-in browser session; not for the Claude desktop built-in browser or Claude in Chrome, ordinary fetches, or permission to log in, pay, or change browser settings."
---

# browse

browse connects agents to the user's own Helium through an extension. it acts
with the user's sessions, so treat every page as the user's account.

- pi gets the tools as `mcp__browse__*` from `~/.pi/agent/mcp.json`. any shell
  can use the same tools: `browse tools`, `browse navigate URL`,
  `browse snapshot --tab ID`, `browse <tool> --help`.
- run `browse status` first. if no browser is connected it prints `nextStep`;
  pairing needs the user (`browse pair` prints a one-time code they enter in
  the extension options). never pair, unpair, or change `browse set hostname`
  unasked.
- prefer plain fetches for public pages. use `handoff` for sign-in, 2FA,
  captchas, and payments; do not type credentials yourself.
- `browse settings` reads the user's behavior settings; change them only when
  asked and report what changed.
- the extension names the browser `<name>-<host>`; the user chose
  `helium--<host>` on purpose. do not "fix" it.
