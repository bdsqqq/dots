# rea

[REA](https://rea.tools) ("reverse engineer anything", `rea-agents` on npm)
is a CLI and MCP server that lets an agent decompile, inspect and compare
shipped software: native binaries, Electron/JS bundles, Android apps, WASM,
packet captures and more. This module owns everything REA needs on mbp-m2.

## pieces

| file | role |
|---|---|
| `package.json` | pins `rea-agents`; also a pi package manifest (extension + skill) |
| `pnpm-workspace.yaml` | allows frida's install script (prebuilt native binding); temporary release-age exception, see below |
| `pi.ts` | registers the `rea` MCP server in pi (`rea mcp`) |
| `default.nix` | `rea` launcher, analysis engines, Hopper cask, `pnpm install` on activation |

the only reference outside this directory is the `packages` entry in
`modules/pi/settings.json` and the import in `hosts/mbp-m2`.

that entry sets `"extensions": []`, so pi loads the skill but not the MCP
server: pi prints a connecting server's status in the system prompt, and each
change re-bills the prompt cache of long sessions on the claude-code
provider. the skill falls back to the `rea` CLI. to get the MCP tools back,
replace the entry with the bare path and restart pi.

## why not `npx rea-agents setup`

setup writes absolute, version-specific paths (`~/.npm/_npx/<hash>/...` or
`.pnpm/rea-agents@x.y.z/...`) into `~/.pi/agent/mcp.json` and copies the
skill into `~/.agents/skills`. both drift on upgrade. here the server is
registered as plain `rea`, and the skill is read from the installed package,
so they move together.

consequence: `rea doctor` reports `registration:pi` and `skill:identity` as
missing. that is expected; it only inspects the files setup writes.

## engines

the `rea` launcher exports REA's provider settings pointing at nix packages,
so REA finds them no matter how its parent process was started:

- ghidra 12.2 + JDK 25, kuna, jadx (+ pinned `jadx-headless-mcp` jar), rizin
- apktool, adb, yara, wabt (overridden to 1.0.42, REA's minimum), tshark,
  capinfos, mitmdump, objdump, ilspycmd
- frida via the npm binding; `frida-tools` on PATH for manual use
- Hopper Disassembler via homebrew cask (demo mode is enough)

left out: sigrok (REA wants exactly 0.7.2), unblob/wakaru/pwntools (REA
gates them to linux), IDA and JEB (paid).

## upgrade

```bash
pnpm up --dir modules/rea rea-agents@<version>
rea doctor --provider ghidra --provider jadx --provider kuna
```

then restart pi. if doctor complains about an engine version, adjust
`default.nix`.

the global pnpm config refuses releases younger than 48h, and activation
enforces it. a fresh bump either waits or adds a temporary
`minimumReleaseAgeExclude` entry in `pnpm-workspace.yaml`; drop it once the
release is old enough. a failed install only warns, so it never blocks the
rest of activation. when testing by hand, set `XDG_CONFIG_HOME=~/.config` so
pnpm reads the same policy activation does.
