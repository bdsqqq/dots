import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

interface Ingress {
  enabled: boolean;
  ping: boolean;
  tcp: number[];
  udp: number[];
  tcpRanges: unknown[];
  udpRanges: unknown[];
  trusted: string[];
  interfaces: Record<string, Record<string, unknown[]>>;
  extraCommands: string;
  sshOpen: boolean;
  tailscaleOpen: boolean;
  up: string[];
  set: string[];
  drv: string;
}

// Explicit LAN openings, by host and interface. Anything else must stay private.
const lanTcp: Record<string, Record<string, number[]>> = {
  "lgo-z2e": { wlp193s0: [7777] }, // terraria
};

// Raw rules bypass the port options above, so each one is listed verbatim.
const rawInput: Record<string, string[]> = {
  "lgo-z2e": [ // ssh over a thunderbolt cable
    "ip6tables -w -A nixos-fw -i thunderbolt0 -s fe80::/64 -p tcp --dport 22 -j nixos-fw-accept",
  ],
};

function assertPrivate(c: Ingress, host = ""): void {
  assert.equal(c.enabled, true);
  assert.equal(c.ping, false);
  for (const ports of [c.tcp, c.udp, c.tcpRanges, c.udpRanges]) assert.deepEqual(ports, []);
  assert.deepEqual([...c.trusted].sort(), ["lo", "tailscale0"]);
  // br-apps is a private container bridge, never a public NIC.
  for (const [name, rules] of Object.entries(c.interfaces)) {
    if (["tailscale0", "br-apps"].includes(name)) continue;
    const allowed = lanTcp[host]?.[name];
    assert.ok(allowed, `${host}: unexpected firewall interface ${name}`);
    const { allowedTCPPorts = [], ...others } = rules;
    assert.deepEqual(allowedTCPPorts, allowed);
    for (const ports of Object.values(others)) assert.deepEqual(ports, []);
  }
  const raw = c.extraCommands.split("\n").map((line) => line.trim()).filter((line) => /nixos-fw|INPUT/.test(line));
  assert.deepEqual(raw, rawInput[host] ?? []);
  assert.equal(c.sshOpen, false);
  assert.equal(c.tailscaleOpen, false);
  for (const flags of [c.up, c.set]) {
    assert.deepEqual(flags.filter((flag) => flag.startsWith("--netfilter-mode")), ["--netfilter-mode=off"]);
  }
  assert.match(c.drv, /\.drv$/);
}

const fixture: Ingress = {
  enabled: true, ping: false, tcp: [], udp: [], tcpRanges: [], udpRanges: [],
  trusted: ["lo", "tailscale0"], interfaces: {}, extraCommands: "", sshOpen: false, tailscaleOpen: false,
  up: ["--netfilter-mode=off"], set: ["--netfilter-mode=off"], drv: "/nix/store/fixture.drv",
};

test("verifier rejects public ports, public trust, and tailscaled's independent firewall bypass", () => {
  assertPrivate(fixture);
  for (const change of [
    { enabled: false }, { ping: true }, { tcp: [22] }, { udp: [41641] },
    { tcpRanges: [{ from: 1, to: 65535 }] }, { udpRanges: [{ from: 1, to: 65535 }] },
    { trusted: ["lo", "tailscale0", "enp1s0"] }, { interfaces: { enp1s0: { allowedTCPPorts: [22] } } },
    { extraCommands: "iptables -A nixos-fw -p tcp --dport 22 -j nixos-fw-accept" },
    { extraCommands: "iptables -I INPUT -j ACCEPT" },
    { sshOpen: true }, { tailscaleOpen: true }, { up: [] }, { set: [] },
    { set: ["--netfilter-mode=off", "--netfilter-mode=on"] },
  ]) assert.throws(() => assertPrivate({ ...fixture, ...change }));
});

test("lan exceptions only cover the listed host, interface, and tcp ports", () => {
  const check = (rules: Record<string, unknown[]>, host = "lgo-z2e", name = "wlp193s0") => assertPrivate(
    { ...fixture, interfaces: { [name]: rules }, extraCommands: (rawInput[host] ?? []).join("\n") }, host);
  check({ allowedTCPPorts: [7777], allowedUDPPorts: [] });
  assert.throws(() => check({ allowedTCPPorts: [7777] }, "htz-relay"));
  assert.throws(() => check({ allowedTCPPorts: [7777] }, "lgo-z2e", "enp1s0"));
  assert.throws(() => check({ allowedTCPPorts: [22, 7777] }));
  assert.throws(() => check({ allowedTCPPorts: [7777], allowedUDPPorts: [7777] }));
});

test("raw input rules only cover the listed host, verbatim", () => {
  const rule = rawInput["lgo-z2e"][0];
  const check = (extraCommands: string, host = "lgo-z2e") => assertPrivate({ ...fixture, extraCommands }, host);
  check(rule);
  assert.throws(() => check(rule, "htz-relay"));
  assert.throws(() => check(rule.replace(" -s fe80::/64", "")));
  assert.throws(() => check(rule.replace("thunderbolt0", "wlp193s0")));
  assert.throws(() => check(`${rule}\n${rule.replace("22", "80")}`));
});

test("all Linux hosts evaluate with private ingress and force their system derivations", {
  skip: process.platform !== "linux" || process.arch !== "x64",
}, () => {
  const root = process.env.PRIVATE_INGRESS_FLAKE ?? fileURLToPath(new URL("../../", import.meta.url));
  const expression = `let
    flake = builtins.getFlake ${JSON.stringify(root)};
    inspect = host: let
      c = flake.nixosConfigurations.\${host}.config;
      f = c.networking.firewall;
      t = c.services.tailscale;
    in {
      enabled = f.enable;
      ping = f.allowPing;
      tcp = f.allowedTCPPorts;
      udp = f.allowedUDPPorts;
      tcpRanges = f.allowedTCPPortRanges;
      udpRanges = f.allowedUDPPortRanges;
      trusted = f.trustedInterfaces;
      interfaces = f.interfaces;
      extraCommands = f.extraCommands;
      sshOpen = c.services.openssh.openFirewall;
      tailscaleOpen = t.openFirewall;
      up = t.extraUpFlags;
      set = t.extraSetFlags;
      drv = c.system.build.toplevel.drvPath;
    };
  in builtins.listToAttrs (map (host: { name = host; value = inspect host; })
    (builtins.attrNames flake.nixosConfigurations))`;
  const result = execFileSync("nix", ["eval", "--impure", "--json", "--no-write-lock-file", "--expr", expression], {
    encoding: "utf8", timeout: 240_000, maxBuffer: 4 * 1024 * 1024,
  });
  for (const [host, config] of Object.entries(JSON.parse(result) as Record<string, Ingress>)) {
    assertPrivate(config, host);
    console.log(`${host}: ${config.drv}`);
  }
});
