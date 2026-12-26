# pi roam

[Pi Roam](https://pi.dev/roam) is a server plus a web page. the mac app is a
window onto that page, and it also starts and supervises the server on
`127.0.0.1:8799`. it is separate from the `pi` CLI in [`../pi`](../pi): it has
its own sessions and model sign-ins, and doesn't load our pi extensions.

- **app:** hosts add `"pi-roam"` to `my.appPins.apps`. the app updates itself and
  [app-pins](../app-pins/README.md) records the build. needs macOS 26.2 and Apple silicon.
- **server:** `my.piRoam.server.enable = true` publishes the loopback server at
  `https://<host>.tail1543a7.ts.net:8799`.
- **agent files:** `AGENTS.md` and `mcp.json` are linked into `~/.config/pi`.

## first run on a server

roam keeps this state in its own store, so nix can't declare it:

1. open Pi Roam and sign in to a model provider.
2. in Global → Settings → Public address, add `<host>.tail1543a7.ts.net:8799`,
   port included. until then the tailnet URL answers 403.
3. close the window and choose Keep Running. this also registers the login item.
4. for another device, use "Sign in another device" and open the one-time link there.
