import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { worktree, type Deps } from "./pins.ts";
import { installVendor, platforms, recordVendor, installedVendor, type VendorApp } from "./vendor.ts";

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
function fixture(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "app-pins-vendor-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home"), repo = join(root, "repo"), files = join(root, "files");
  for (const dir of [home, join(repo, "modules"), files]) mkdirSync(dir, { recursive: true });
  return { root, home, repo, files };
}
function deps(api: Record<string, unknown>, files: Record<string, string>): Deps {
  return {
    run: (command, args) => execFileSync(command, args, { encoding: "utf8" }),
    text: async url => { if (!(url in api)) throw new Error(`no fixture for ${url}`); return JSON.stringify(api[url]); },
    download: async (url, dest) => {
      if (!(url in files)) throw new Error(`no artifact for ${url}`);
      writeFileSync(dest, readFileSync(files[url]));
    },
  };
}

// claude: one executable per version under versions/, selected by ~/.local/bin/claude.
const claudeApp = (home: string): VendorApp =>
  ({ name: "claude", kind: "vendor", layout: "claude", pin: "modules/claude/app-pin.json", watch: [], home });
const claudeBase = "https://downloads.claude.ai/claude-code-releases";
function claudeRelease(files: string, version: string) {
  const binaries = Object.fromEntries(platforms.map(p => {
    const file = join(files, `claude-${version}-${p}`);
    writeFileSync(file, `#!/bin/sh\necho ${version} ${p}\n`);
    return [p, file];
  }));
  return {
    api: { [`${claudeBase}/${version}/manifest.json`]: { version,
      platforms: Object.fromEntries(platforms.map(p => [p, { checksum: digest(binaries[p]), size: 1 }])) } },
    files: Object.fromEntries(platforms.map(p => [`${claudeBase}/${version}/${p}/claude`, binaries[p]])),
  };
}
function claudeInstall(home: string, version: string) {
  const file = join(home, ".local/share/claude/versions", version);
  mkdirSync(join(home, ".local/share/claude/versions"), { recursive: true });
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(file, "native\n", { mode: 0o755 });
  rmSync(join(home, ".local/bin/claude"), { force: true });
  symlinkSync(file, join(home, ".local/bin/claude"));
}

test("claude: record pins every platform's build of the installed version", async t => {
  const f = fixture(t), app = claudeApp(f.home), v = claudeRelease(f.files, "2.1.329");
  assert.deepEqual(await recordVendor(app, worktree(f.repo), deps({}, {})), { status: "absent" });
  claudeInstall(f.home, "2.1.329");
  const r = await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  assert.deepEqual(r, { status: "recorded", from: undefined, to: "2.1.329", linuxAdvanced: false, changed: true });
  const pin = JSON.parse(readFileSync(join(f.repo, app.pin), "utf8"));
  assert.deepEqual(Object.keys(pin.builds), [...platforms]);
  assert.equal(pin.builds["linux-x64"].url, `${claudeBase}/2.1.329/linux-x64/claude`);
  assert.equal(pin.builds["linux-x64"].sha256, digest(v.files[`${claudeBase}/2.1.329/linux-x64/claude`]));
  claudeInstall(f.home, "2.1.300");
  assert.equal((await recordVendor(app, worktree(f.repo), deps({}, {}))).status, "unchanged", "an older install never lowers the pin");
});

test("claude: install selects the pinned build, and leaves equal or newer installs alone", async t => {
  const f = fixture(t), app = claudeApp(f.home), v = claudeRelease(f.files, "2.1.329");
  claudeInstall(f.home, "2.1.329");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  rmSync(join(f.home, ".local"), { recursive: true });
  assert.deepEqual(await installVendor(app, worktree(f.repo), deps({}, v.files), "linux-x64"), { status: "installed", version: "2.1.329" });
  const link = join(f.home, ".local/bin/claude");
  assert.equal(readlinkSync(link), join(f.home, ".local/share/claude/versions/2.1.329"));
  assert.match(execFileSync(link, { encoding: "utf8" }), /2\.1\.329 linux-x64/, "the platform's own build, executable");
  assert.equal((await installVendor(app, worktree(f.repo), deps({}, {}), "linux-x64")).status, "current");
  claudeInstall(f.home, "2.2.0");
  assert.equal((await installVendor(app, worktree(f.repo), deps({}, {}), "linux-x64")).status, "newer");
  assert.equal(readlinkSync(link), join(f.home, ".local/share/claude/versions/2.2.0"), "a self-updated cli is never downgraded");
});

test("claude: a tampered download is rejected and the old build stays selected", async t => {
  const f = fixture(t), app = claudeApp(f.home), v = claudeRelease(f.files, "2.1.329");
  claudeInstall(f.home, "2.1.329");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  claudeInstall(f.home, "2.1.300");
  rmSync(join(f.home, ".local/share/claude/versions/2.1.329"));
  const evil = join(f.files, "evil");
  writeFileSync(evil, "#!/bin/sh\necho pwned\n");
  const tampered = Object.fromEntries(Object.keys(v.files).map(url => [url, evil]));
  await assert.rejects(installVendor(app, worktree(f.repo), deps({}, tampered), "linux-x64"), /hash mismatch/);
  assert.equal(readlinkSync(join(f.home, ".local/bin/claude")), join(f.home, ".local/share/claude/versions/2.1.300"));
  assert.ok(!existsSync(join(f.home, ".local/share/claude/versions/2.1.329")));
});

test("a cli that is not the vendor's native install is refused, not overwritten", async t => {
  const f = fixture(t), app = claudeApp(f.home);
  mkdirSync(join(f.home, ".local/bin"), { recursive: true });
  symlinkSync("/opt/elsewhere/claude", join(f.home, ".local/bin/claude"));
  assert.throws(() => installedVendor(app), /not a native install/);
  rmSync(join(f.home, ".local/bin/claude"));
  writeFileSync(join(f.home, ".local/bin/claude"), "#!/bin/sh\n");
  assert.throws(() => installedVendor(app), /not a vendor link/);
});

// codex: one package directory per release, selected by standalone/current.
const codexApp = (home: string): VendorApp =>
  ({ name: "codex", kind: "vendor", layout: "codex", pin: "modules/codex/app-pin.json", watch: [], home });
const targets = { "darwin-arm64": "aarch64-apple-darwin", "linux-x64": "x86_64-unknown-linux-musl", "linux-arm64": "aarch64-unknown-linux-musl" };
const codexBase = "https://releases.openai.com/codex/releases";
function codexPackage(dir: string, version: string, target: string) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin/codex"), `#!/bin/sh\necho codex-cli ${version}\n`, { mode: 0o755 });
  writeFileSync(join(dir, "codex-package.json"), JSON.stringify({ layoutVersion: 1, version, target, entrypoint: "bin/codex" }));
}
function codexRelease(files: string, version: string, overrideTarget?: string) {
  const archives = Object.fromEntries(Object.entries(targets).map(([p, target]) => {
    const stage = join(files, `stage-${version}-${p}`), archive = join(files, `codex-${version}-${p}.tar.gz`);
    codexPackage(stage, version, overrideTarget ?? target);
    execFileSync("tar", ["-czf", archive, "-C", stage, "."]);
    return [p, archive];
  }));
  const url = (p: string) => `${codexBase}/${version}/codex-package-${targets[p as keyof typeof targets]}.tar.gz`;
  return {
    api: { [`${codexBase}/${version}/release.json`]: { tag_name: `rust-v${version}`, assets: Object.keys(targets).map(p => (
      { name: `codex-package-${targets[p as keyof typeof targets]}.tar.gz`, browser_download_url: url(p), digest: `sha256:${digest(archives[p])}` })) } },
    files: Object.fromEntries(Object.keys(targets).map(p => [url(p), archives[p]])),
  };
}
function codexInstall(home: string, version: string, target = targets["darwin-arm64"]) {
  const root = join(home, ".codex/packages/standalone"), release = join(root, "releases", `${version}-${target}`);
  codexPackage(release, version, target);
  rmSync(join(root, "current"), { force: true });
  symlinkSync(release, join(root, "current"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  rmSync(join(home, ".local/bin/codex"), { force: true });
  symlinkSync(join(root, "current/bin/codex"), join(home, ".local/bin/codex"));
}

test("codex: record pins every platform's package for the selected release", async t => {
  const f = fixture(t), app = codexApp(f.home), v = codexRelease(f.files, "0.169.1");
  codexInstall(f.home, "0.169.1");
  assert.equal((await recordVendor(app, worktree(f.repo), deps(v.api, {}))).status, "recorded");
  const pin = JSON.parse(readFileSync(join(f.repo, app.pin), "utf8"));
  assert.equal(pin.version, "0.169.1");
  assert.equal(pin.builds["linux-arm64"].url, `${codexBase}/0.169.1/codex-package-aarch64-unknown-linux-musl.tar.gz`);
});

test("codex: install unpacks into the vendor layout and moves only the selection", async t => {
  const f = fixture(t), app = codexApp(f.home), v = codexRelease(f.files, "0.169.1");
  codexInstall(f.home, "0.169.1");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  codexInstall(f.home, "0.167.0", targets["linux-x64"]);
  const root = join(f.home, ".codex/packages/standalone");
  writeFileSync(join(root, "auto-update-version"), "0.167.0-x86_64-unknown-linux-musl");
  assert.deepEqual(await installVendor(app, worktree(f.repo), deps({}, v.files), "linux-x64"), { status: "installed", version: "0.169.1" });
  const release = join(root, "releases/0.169.1-x86_64-unknown-linux-musl");
  assert.equal(readlinkSync(join(root, "current")), release);
  assert.equal(readlinkSync(join(release, "codex")), "bin/codex", "the alias the vendor installer expects");
  assert.match(execFileSync(join(f.home, ".local/bin/codex"), { encoding: "utf8" }), /codex-cli 0\.169\.1/);
  assert.equal(readFileSync(join(root, "selection-history"), "utf8").split("\n").slice(0, 2).join(" "),
    "0.169.1-x86_64-unknown-linux-musl 0.167.0-x86_64-unknown-linux-musl");
  assert.ok(!existsSync(join(root, "auto-update-version")), "a pinned release is not on the latest channel");
  assert.equal((await installVendor(app, worktree(f.repo), deps({}, {}), "linux-x64")).status, "current");
});

test("codex: an archive for the wrong target is rejected before anything is selected", async t => {
  const f = fixture(t), app = codexApp(f.home);
  codexInstall(f.home, "0.169.1");
  await recordVendor(app, worktree(f.repo), deps(codexRelease(f.files, "0.169.1").api, {}));
  const wrong = codexRelease(join(f.files), "0.169.1", "aarch64-apple-darwin");
  codexInstall(f.home, "0.167.0", targets["linux-x64"]);
  // the digests match the wrong archives, so only the package check can catch them.
  const pinned = JSON.parse(readFileSync(join(f.repo, app.pin), "utf8"));
  for (const p of platforms) pinned.builds[p].sha256 = digest(wrong.files[pinned.builds[p].url]);
  writeFileSync(join(f.repo, app.pin), JSON.stringify(pinned));
  await assert.rejects(installVendor(app, worktree(f.repo), deps({}, wrong.files), "linux-x64"), /not the pinned build/);
  const root = join(f.home, ".codex/packages/standalone");
  assert.equal(readlinkSync(join(root, "current")), join(root, "releases/0.167.0-x86_64-unknown-linux-musl"));
});

test("codex: an update that lands while the pin downloads wins", async t => {
  const f = fixture(t), app = codexApp(f.home), v = codexRelease(f.files, "0.169.1");
  codexInstall(f.home, "0.169.1");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  codexInstall(f.home, "0.167.0", targets["linux-x64"]);
  const d = deps({}, v.files);
  const racing: Deps = { ...d, download: async (url, dest) => { await d.download(url, dest); codexInstall(f.home, "0.171.0", targets["linux-x64"]); } };
  assert.deepEqual(await installVendor(app, worktree(f.repo), racing, "linux-x64"), { status: "newer", version: "0.171.0" });
  const root = join(f.home, ".codex/packages/standalone");
  assert.equal(readlinkSync(join(root, "current")), join(root, "releases/0.171.0-x86_64-unknown-linux-musl"));
});

// blood: one toolchain per version, selected by ~/.blood/default.
const bloodApp = (home: string): VendorApp =>
  ({ name: "blood", kind: "vendor", layout: "blood", pin: "modules/blood/app-pin.json", watch: [], home });
const bloodTargets = { "darwin-arm64": "macos-arm64", "linux-x64": "linux-x86_64", "linux-arm64": "linux-arm64" };
function bloodToolchain(dir: string, version: string) {
  mkdirSync(join(dir, "std-store"), { recursive: true });
  for (const name of ["blood", "blood-dev"]) writeFileSync(join(dir, name), `#!/bin/sh\necho "blood ${version} (#abc)"\n`, { mode: 0o755 });
  writeFileSync(join(dir, "std-store/sysroot.k2"), "std\n");
}
function bloodRelease(files: string, version: string, reported = version) {
  const base = `https://github.com/anomalyco/blood/releases/download/v${version}`;
  const archives = Object.fromEntries(Object.values(bloodTargets).map(target => {
    const stage = join(files, `blood-${version}-${target}`), archive = `${stage}.tar.gz`;
    bloodToolchain(stage, reported);
    execFileSync("tar", ["-czf", archive, "-C", stage, "."]);
    return [`${base}/blood-${version}-${target}.tar.gz`, archive];
  }));
  return {
    api: { [`https://api.github.com/repos/anomalyco/blood/releases/tags/v${version}`]: { tag_name: `v${version}`,
      assets: Object.entries(archives).map(([url, file]) => (
        { name: url.slice(base.length + 1), browser_download_url: url, digest: `sha256:${digest(file)}` })) } },
    files: archives,
  };
}
/** what `blood update` leaves behind. */
function bloodInstall(home: string, version: string) {
  const root = join(home, ".blood");
  bloodToolchain(join(root, "toolchains", `v${version}`), version);
  mkdirSync(join(root, "bin"), { recursive: true });
  for (const [link, target] of [["default", `toolchains/v${version}`], ["bin/blood", "../default/blood"], ["bin/blood-dev", "../default/blood-dev"]]) {
    rmSync(join(root, link), { force: true });
    symlinkSync(target, join(root, link));
  }
}

test("blood: an update on one host is recorded, then installed on a fresh one", async t => {
  const f = fixture(t), app = bloodApp(f.home), v = bloodRelease(f.files, "0.0.26");
  bloodInstall(f.home, "0.0.26");
  assert.equal((await recordVendor(app, worktree(f.repo), deps(v.api, {}))).status, "recorded");
  const other = join(f.root, "other"), fresh = bloodApp(other), root = join(other, ".blood");
  assert.deepEqual(await installVendor(fresh, worktree(f.repo), deps({}, v.files), "linux-x64"), { status: "installed", version: "0.0.26" });
  assert.equal(readlinkSync(join(root, "default")), "toolchains/v0.0.26", "the vendor's own relative link");
  assert.equal(readlinkSync(join(root, "bin/blood")), "../default/blood");
  assert.equal(readFileSync(join(root, "toolchains/v0.0.26/.source-repo"), "utf8"), "anomalyco/blood\n");
  const command = join(root, "bin/blood");
  assert.match(execFileSync(command, { encoding: "utf8" }), /^blood 0\.0\.26 /);
  // the command follows a later `blood update`, which the pin never undoes.
  bloodInstall(other, "0.0.27");
  assert.match(execFileSync(command, { encoding: "utf8" }), /^blood 0\.0\.27 /);
  assert.equal((await installVendor(fresh, worktree(f.repo), deps({}, {}), "linux-x64")).status, "newer");
});

test("blood: a broken default is repaired from the pin", async t => {
  const f = fixture(t), app = bloodApp(f.home), v = bloodRelease(f.files, "0.0.26");
  bloodInstall(f.home, "0.0.26");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  rmSync(join(f.home, ".blood/toolchains/v0.0.26/std-store/sysroot.k2"));
  assert.deepEqual(await recordVendor(app, worktree(f.repo), deps({}, {})), { status: "absent" });
  await installVendor(app, worktree(f.repo), deps({}, v.files), "linux-x64");
  assert.equal(installedVendor(app)?.version, "0.0.26");
});

test("blood: a mislabelled archive or a foreign shim changes nothing", async t => {
  const f = fixture(t), app = bloodApp(f.home), v = bloodRelease(f.files, "0.0.26");
  bloodInstall(f.home, "0.0.26");
  await recordVendor(app, worktree(f.repo), deps(v.api, {}));
  rmSync(join(f.home, ".blood"), { recursive: true });
  bloodInstall(f.home, "0.0.25");
  const selected = join(f.home, ".blood/default");
  rmSync(join(f.home, ".blood/bin/blood"));
  writeFileSync(join(f.home, ".blood/bin/blood"), "#!/bin/sh\n");
  await assert.rejects(installVendor(app, worktree(f.repo), deps({}, v.files), "linux-x64"), /not a vendor link/);
  assert.equal(readlinkSync(selected), "toolchains/v0.0.25");
  bloodInstall(f.home, "0.0.25");
  rmSync(join(f.home, ".blood/toolchains/v0.0.26"), { recursive: true });
  const wrong = bloodRelease(f.files, "0.0.26", "0.0.24"), pinned = JSON.parse(readFileSync(join(f.repo, app.pin), "utf8"));
  for (const p of platforms) pinned.builds[p].sha256 = digest(wrong.files[pinned.builds[p].url]);
  writeFileSync(join(f.repo, app.pin), JSON.stringify(pinned));
  await assert.rejects(installVendor(app, worktree(f.repo), deps({}, wrong.files), "linux-x64"), /not the pinned build/);
  assert.equal(readlinkSync(selected), "toolchains/v0.0.25");
});

test("a bump written to the pre-move pin path still counts", async t => {
  const f = fixture(t), app = claudeApp(f.home), old = claudeRelease(f.files, "2.1.300"), v = claudeRelease(f.files, "2.1.329");
  claudeInstall(f.home, "2.1.300");
  await recordVendor(app, worktree(f.repo), deps(old.api, {}));
  // a publisher still on the old code records 2.1.329 at the legacy path.
  mkdirSync(join(f.repo, "modules/app-pins/pins"), { recursive: true });
  claudeInstall(f.home, "2.1.329");
  await recordVendor({ ...app, pin: "modules/app-pins/pins/claude.json" }, worktree(f.repo), deps(v.api, {}));
  assert.equal(JSON.parse(readFileSync(join(f.repo, app.pin), "utf8")).version, "2.1.300");
  // an older host installs the higher of the two.
  claudeInstall(f.home, "2.1.300");
  assert.deepEqual(await installVendor(app, worktree(f.repo), deps({}, v.files), "linux-x64"), { status: "installed", version: "2.1.329" });
  // and a new publisher on that version sees it as already pinned.
  assert.equal((await recordVendor(app, worktree(f.repo), deps(v.api, {}))).status, "unchanged");
});
