import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
interface Role {
  hostname: string;
  nativeT3: boolean;
  gogAuth: boolean;
  mounts: string[];
  requiredMounts: string[];
  units: string[];
  buildDir: string;
  bootstrap: string;
  sshKeys: string[];
  checkoutSync: string[];
  runtimeApply: string[];
  activationAfter: string[];
  drv: string;
}

function assertIndependent(role: Role): void {
  assert.equal(role.hostname, "htz-lab");
  assert.equal(role.nativeT3, true);
  assert.equal(role.gogAuth, false);
  assert.ok(!role.mounts.some((p) => p.startsWith("/mnt/xfs-vdo")));
  assert.ok(role.mounts.includes("/home/bdsqqq"));
  // a missing projects volume must not stop the host from booting.
  assert.deepEqual(role.requiredMounts, ["/"]);
  assert.ok(!role.units.some((p) => p.includes("working-storage")));
  assert.ok(!role.buildDir.includes("xfs-vdo"));
  assert.ok(role.bootstrap.endsWith("/modules/tailscale/tailnet/secrets/machines/htz-lab.yaml"));
  assert.deepEqual(role.sshKeys, ["/etc/ssh/ssh_host_ed25519_key"]);
  assert.ok(role.checkoutSync.some((cmd) => cmd.endsWith("fetch origin main")));
  assert.ok(role.checkoutSync.some((cmd) => cmd.endsWith("-c merge.autoStash=false merge --ff-only origin/main")));
  assert.ok(role.runtimeApply.some((cmd) => cmd.endsWith("restart home-manager-bdsqqq.service")));
  assert.ok(role.activationAfter.includes("network-online.target"));
  assert.ok(role.activationAfter.includes("tailscaled-autoconnect.service"));
  assert.ok(role.drv.endsWith(".drv"));
}

const fixture: Role = {
  hostname: "htz-lab", nativeT3: true, gogAuth: false,
  mounts: ["/", "/home/bdsqqq", "/mnt/projects", "/tmp"], requiredMounts: ["/"], units: [], buildDir: "",
  bootstrap: "/source/modules/tailscale/tailnet/secrets/machines/htz-lab.yaml",
  sshKeys: ["/etc/ssh/ssh_host_ed25519_key"],
  checkoutSync: ["git fetch origin main", "git -c merge.autoStash=false merge --ff-only origin/main"],
  runtimeApply: ["systemctl restart home-manager-bdsqqq.service"],
  activationAfter: ["network-online.target", "tailscaled-autoconnect.service"], drv: "/nix/store/fixture.drv",
};

test("role verifier rejects inherited storage and enrollment", () => {
  assertIndependent(fixture);
  for (const change of [
    { mounts: [...fixture.mounts, "/mnt/xfs-vdo"] },
    { requiredMounts: ["/", "/mnt/projects"] },
    { units: ["working-storage-prepare"] },
    { buildDir: "/mnt/xfs-vdo/nix-build" },
    { bootstrap: "/source/modules/tailscale/tailnet/secrets/machines/htz-xfs-lab.yaml" },
    { gogAuth: true },
    { checkoutSync: [] },
    { runtimeApply: [] },
    { activationAfter: [] },
  ]) assert.throws(() => assertIndependent({ ...fixture, ...change }));
});

test("machine bootstrap is encrypted to its own machine, not to the old runner", () => {
  const { machines } = JSON.parse(readFileSync(`${root}/modules/tailscale/tailnet/machines.json`, "utf8"));
  const fresh = machines["htz-lab"];
  assert.equal(fresh.bootstrapGeneration, 1);
  assert.equal(fresh.tag, "tag:service-host");
  // the workflow encrypts each bootstrap key by its file's rule in .sops.yaml.
  const config = readFileSync(`${root}/.sops.yaml`, "utf8");
  const rule = (machine: string) => {
    const at = config.indexOf(`  - path_regex: ^modules/tailscale/tailnet/secrets/machines/${machine}\\.yaml$\n`);
    assert.notEqual(at, -1, `${machine} has no rule of its own`);
    return [...config.slice(at).split("\n  - path_regex:")[0]!.matchAll(/- \*(\w+)/g)].map((m) => m[1]);
  };
  assert.deepEqual(rule("htz-lab"), ["user_bdsqqq", "host_htz_lab"]);
  assert.deepEqual(rule("htz-xfs-lab"), ["user_bdsqqq", "host_htz_xfs_lab"]);
});

test("native source catch-up fast-forwards but preserves dirty and divergent work", () => {
  const temp = mkdtempSync(join(tmpdir(), "htz-lab-git-"));
  const origin = join(temp, "origin.git"), publisher = join(temp, "publisher"), checkout = join(temp, "checkout");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", [
    "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const publish = (file: string, value: string) => {
    writeFileSync(join(publisher, file), value);
    git(publisher, "add", file);
    git(publisher, "commit", "-m", "fixture");
    git(publisher, "push", "origin", "main");
  };
  const merge = () => git(checkout, "-c", "merge.autoStash=false", "merge", "--ff-only", "origin/main");
  try {
    git(temp, "init", "--bare", "--initial-branch=main", origin);
    git(temp, "clone", origin, publisher);
    publish("notes", "original");
    git(temp, "clone", origin, checkout);
    writeFileSync(join(checkout, "notes"), "unpublished edit");
    writeFileSync(join(checkout, "draft"), "untracked draft");
    publish("manifest", "published update");
    git(checkout, "fetch", "origin", "main");
    merge();
    assert.equal(readFileSync(join(checkout, "manifest"), "utf8"), "published update");
    assert.equal(readFileSync(join(checkout, "notes"), "utf8"), "unpublished edit");
    publish("notes", "conflicting published update");
    git(checkout, "fetch", "origin", "main");
    assert.throws(merge);
    assert.equal(readFileSync(join(checkout, "notes"), "utf8"), "unpublished edit");
    git(checkout, "add", "notes");
    git(checkout, "commit", "-m", "unpublished local commit");
    const localHead = git(checkout, "rev-parse", "HEAD");
    assert.throws(merge);
    assert.equal(git(checkout, "rev-parse", "HEAD"), localHead);
    assert.equal(readFileSync(join(checkout, "draft"), "utf8"), "untracked draft");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("evaluated native Linux role is independent and forces its system derivation", {
  skip: process.platform !== "linux" || process.arch !== "x64",
}, () => {
  const role: Role = JSON.parse(execFileSync("nix", [
    "eval", "--json", "--no-write-lock-file",
    // Let Nix detect Git: an explicit path: would also copy ignored local state.
    `${root}#nixosConfigurations.htz-lab.config`, "--apply", `c: {
      hostname = c.networking.hostName;
      nativeT3 = c.my.t3Code.nativeService.enable;
      gogAuth = c.my.gog.enable;
      mounts = builtins.attrNames c.fileSystems;
      requiredMounts = builtins.filter (m: !(builtins.elem "nofail" c.fileSystems.\${m}.options)) (builtins.attrNames c.fileSystems);
      units = builtins.attrNames c.systemd.services;
      buildDir = c.nix.settings."build-dir" or "";
      bootstrap = toString c.sops.secrets.tailscale_auth_key.sopsFile;
      sshKeys = c.sops.age.sshKeyPaths;
      checkoutSync = c.systemd.services.nixos-upgrade.serviceConfig.ExecStartPre;
      runtimeApply = c.systemd.services.nixos-upgrade.serviceConfig.ExecStartPost;
      activationAfter = c.systemd.services.home-manager-bdsqqq.after;
      drv = c.system.build.toplevel.drvPath;
    }`,
  ], { cwd: root, encoding: "utf8", timeout: 180_000 }));
  assertIndependent(role);
});
