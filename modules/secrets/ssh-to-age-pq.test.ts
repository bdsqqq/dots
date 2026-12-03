// needs age >= 1.3, sops >= 3.12 and ssh-keygen on PATH.
// checks.ssh-to-age-pq provides them, plus the two binaries named by
// SSH_TO_AGE_PQ and SOPS_INSTALL_SECRETS for the tests that skip without them.
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  LABEL,
  bech32Encode,
  deriveIdentity,
  identityFromSeed,
  readSopsFile,
  readEd25519Seed,
  recipientOf,
  sopsConfigKeys,
  sopsFiles,
} from "./ssh-to-age-pq.ts";

const script = fileURLToPath(new URL("./ssh-to-age-pq.ts", import.meta.url));

type Options = Partial<SpawnSyncOptionsWithStringEncoding>;
const run = (cmd: string, args: string[], options: Options = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", timeout: 60_000, ...options });
const ok = (cmd: string, args: string[], options: Options = {}) => {
  const out = run(cmd, args, options);
  assert.equal(out.status, 0, `${cmd} ${args.join(" ")}: ${out.stderr || out.error}`);
  return out.stdout;
};
const cli = (args: string[], options: Options = {}) => run(process.execPath, [script, ...args], options);

function scratch(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "ssh-to-age-pq-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** an unencrypted openssh-key-v1 file holding `seed`: vectors need no committed private key. */
function opensshKey(seed: Uint8Array): string {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const pub = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }))
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const str = (value: Uint8Array | string) => Buffer.concat([u32(Buffer.from(value).length), Buffer.from(value)]);
  const blob = Buffer.concat([str("ssh-ed25519"), str(pub)]);
  let priv = Buffer.concat([u32(7), u32(7), blob, str(Buffer.concat([seed, pub])), str("test")]);
  for (let i = 1; priv.length % 8; i++) priv = Buffer.concat([priv, Buffer.from([i])]);
  const raw = Buffer.concat([Buffer.from("openssh-key-v1\0"), str("none"), str("none"), str(""), u32(1), str(blob), str(priv)]);
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.toString("base64").match(/.{1,70}/g)!.join("\n")}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

/** a key file for a random seed, with its identity and recipient. */
function host(dir: string, name: string) {
  const key = join(dir, name);
  writeFileSync(key, opensshKey(randomBytes(32)), { mode: 0o600 });
  const identity = deriveIdentity(readFileSync(key, "utf8"));
  return { key, identity, recipient: recipientOf(identity) };
}

function encrypt(dir: string, name: string, recipients: string[], body = `${name}: plaintext-${name}\n`): string {
  const plain = join(dir, `${name}.plain.yaml`);
  writeFileSync(plain, body);
  const file = join(dir, `${name}.yaml`);
  // --config /dev/null: a test that writes its own .sops.yaml still chooses the recipients here.
  writeFileSync(file, ok("sops", ["--config", "/dev/null", "encrypt", "--age", recipients.join(","), plain], { cwd: dir }));
  rmSync(plain);
  return file;
}

/** sops with no identities but the ones `env` names. */
const sops = (dir: string, args: string[], env: Record<string, string>) =>
  run("sops", args, { cwd: dir, env: { PATH: process.env.PATH!, HOME: dir, XDG_CONFIG_HOME: dir, ...env } });

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i);
const IDENTITY = "AGE-SECRET-KEY-PQ-1WRSDJS0Y5959K6JLQK30QTRTKCPRAURAF4AARGVUWF2M7WKH99RQ455XTS";

test("known answer: the frozen derivation still maps a fixed seed to the same identity and recipient", () => {
  // both values were computed outside this file's code: HKDF with python's
  // hmac/hashlib and the BIP-173 reference bech32, the recipient by age-keygen.
  // if this fails, the change orphans every secret encrypted to a derived
  // recipient. revert it; do not update the vector.
  assert.equal(LABEL, "ssh-to-age-pq v1: ed25519 seed -> age mlkem768x25519");
  assert.equal(identityFromSeed(SEED), IDENTITY);
  assert.equal(deriveIdentity(opensshKey(SEED)), IDENTITY);
  const recipient = recipientOf(IDENTITY);
  assert.match(recipient, /^age1pq1/);
  assert.equal(
    createHash("sha256").update(recipient).digest("hex"),
    "129fdd1e6eb7d36312152d05cfb1510cb936057cf458fba8f46566554d6ed5df",
  );
});

test("bech32 matches the BIP-173 vector", () => {
  assert.equal(bech32Encode("a", new Uint8Array()), "a12uel5l");
});

test("reads the seed of a real ssh-keygen key and refuses keys without one", (t) => {
  const dir = scratch(t);
  const keygen = (name: string, ...args: string[]) => {
    ok("ssh-keygen", ["-q", "-f", join(dir, name), ...args]);
    return readFileSync(join(dir, name), "utf8");
  };
  const plain = keygen("plain", "-t", "ed25519", "-N", "");
  const pub = Buffer.from(readFileSync(join(dir, "plain.pub"), "utf8").split(" ")[1]!, "base64");
  const seed = Buffer.from(readEd25519Seed(plain));
  assert.equal(seed.length, 32);
  assert.ok(!pub.includes(seed), "the seed is not the public key");
  // ssh-keygen reads the test's own key builder as the same key, so the vectors above use a real layout.
  writeFileSync(join(dir, "rebuilt"), opensshKey(seed), { mode: 0o600 });
  assert.equal(Buffer.from(ok("ssh-keygen", ["-y", "-f", join(dir, "rebuilt")]).split(" ")[1]!, "base64").compare(pub), 0);

  assert.throws(() => deriveIdentity(keygen("locked", "-t", "ed25519", "-N", "passphrase")), /passphrase-encrypted/);
  assert.throws(() => deriveIdentity(keygen("ecdsa", "-t", "ecdsa", "-N", "")), /unsupported key type ecdsa/);
  assert.throws(() => deriveIdentity("not a key"), /not an openssh-key-v1 file/);
});

test("identity and recipient print one line per key, or nothing when any key is unusable", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const b = host(dir, "b");
  assert.equal(cli(["identity", a.key, b.key]).stdout, `${a.identity}\n${b.identity}\n`);
  assert.equal(cli(["recipient", a.key]).stdout, `${a.recipient}\n`);

  // sops adds whatever the command prints to its identities, so a failure must not print a partial list.
  const missing = cli(["identity", a.key, join(dir, "missing")]);
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /missing: ENOENT/);

  assert.equal(cli(["identity", "--optional", a.key]).status, 1);
  assert.equal(cli(["frobnicate"]).status, 2);
});

test("sops decrypts a post-quantum-only file through SOPS_AGE_KEY_CMD, and not without it", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const b = host(dir, "b");
  const file = encrypt(dir, "pq", [a.recipient]);
  const command = (key: string) => `'${process.execPath}' '${script}' identity '${key}'`;

  const derived = sops(dir, ["decrypt", file], { SOPS_AGE_KEY_CMD: command(a.key) });
  assert.equal(derived.status, 0, derived.stderr);
  assert.match(derived.stdout, /plaintext-pq/);

  assert.notEqual(sops(dir, ["decrypt", file], {}).status, 0);
  assert.notEqual(sops(dir, ["decrypt", file], { SOPS_AGE_KEY_CMD: command(b.key) }).status, 0);
  // an unreadable key is reported as the reason, not as a generic missing identity.
  const unreadable = sops(dir, ["decrypt", file], { SOPS_AGE_KEY_CMD: command(join(dir, "missing")) });
  assert.notEqual(unreadable.status, 0);
  assert.match(unreadable.stderr, /failed to execute command|exit status 1/);
});

test("real sops output is read by its metadata, and other files are not sops files", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const b = host(dir, "b");
  const yaml = readFileSync(encrypt(dir, "secret", [a.recipient, b.recipient]), "utf8");
  assert.deepEqual(readSopsFile("secret.yaml", yaml), { metadata: ["age", "lastmodified", "mac", "unencrypted_suffix", "version"], recipients: [a.recipient, b.recipient] });
  // the json sops writes for formats it does not parse, such as a cookie jar.
  writeFileSync(join(dir, "jar.txt"), "cookie\n");
  const binary = ok("sops", ["--config", "/dev/null", "encrypt", "--age", a.recipient, join(dir, "jar.txt")], { cwd: dir });
  const jar = readSopsFile("jar.txt", binary);
  assert.ok(jar && typeof jar !== "string");
  assert.deepEqual(jar.recipients, [a.recipient]);
  assert.deepEqual([...jar.metadata].sort(), ["age", "lastmodified", "mac", "version"]);

  assert.equal(readSopsFile("plain.yaml", "token: plaintext\n"), null);
  assert.equal(readSopsFile("workflow.yaml", "run: sops encrypt --age x\n"), null);
  assert.equal(readSopsFile("package.json", JSON.stringify({ name: "sops" })), null);
  assert.equal(readSopsFile("tool.ts", readFileSync(script, "utf8")), null);
  assert.equal(readSopsFile("test.ts", readFileSync(fileURLToPath(import.meta.url), "utf8")), null);
  // real ciphertext under a name or layout sops would not read back is refused, never skipped.
  const refused = /not laid out the way sops writes it/;
  assert.match(String(readSopsFile("secret.yaml", yaml.replaceAll("\n", "\r\n"))), refused);
  assert.match(String(readSopsFile("secret.yaml.bak", yaml)), refused);
  assert.match(String(readSopsFile("jar.txt", binary.slice(0, -3))), refused);
  // cut off before the mac, and with one line of a wrapped key missing.
  assert.match(String(readSopsFile("secret.yaml", yaml.split("    mac:")[0]!)), refused);
  assert.match(String(readSopsFile("secret.yaml", yaml.replace(/\n +-----END AGE ENCRYPTED FILE-----/, ""))), refused);

  mkdirSync(join(dir, "node_modules/pkg"), { recursive: true });
  writeFileSync(join(dir, "node_modules/pkg/secret.yaml"), yaml);
  assert.deepEqual([...sopsFiles(dir).files.keys()], ["secret.yaml"]);
});

test("check passes only when the key is in .sops.yaml and opens every file encrypted to it", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const b = host(dir, "b");
  const config = join(dir, ".sops.yaml");
  const check = (...keys: string[]) => cli(["check", ...keys], { cwd: dir });
  const listed = `keys:\n  - &host_a ${a.recipient} # derived\n`;
  writeFileSync(config, listed);
  assert.deepEqual([...sopsConfigKeys(listed)], [["host_a", a.recipient]]);

  encrypt(dir, "one", [a.recipient]);
  encrypt(dir, "two", [a.recipient, b.recipient]);
  const pass = check(a.key);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /listed in \.sops\.yaml as &host_a/);
  assert.match(pass.stdout, /decrypts all 2 files encrypted to &host_a with the derived identity alone/);
  assert.doesNotMatch(pass.stdout + pass.stderr, /plaintext-|AGE-SECRET-KEY/);

  const unlisted = check(a.key, b.key);
  assert.equal(unlisted.status, 1);
  assert.match(unlisted.stdout, new RegExp(`FAIL .*b: its recipient is not in \\.sops\\.yaml.*\\n  - &<name> ${b.recipient}`));

  const c = host(dir, "c");
  writeFileSync(config, `${listed}  - &host_c ${c.recipient}\n`);
  const noFile = check(c.key);
  assert.equal(noFile.status, 1);
  assert.match(noFile.stdout, /no file is encrypted to &host_c.*sops updatekeys/);

  // a file that names the recipient but cannot be opened, as after a damaged rewrap.
  const two = join(dir, "two.yaml");
  writeFileSync(two, readFileSync(two, "utf8").replace(/(mac: ENC\[AES256_GCM,data:)../, "$1AA"));
  const damaged = check(a.key);
  assert.equal(damaged.status, 1);
  assert.match(damaged.stdout, /FAIL .*a: cannot decrypt two\.yaml/);
});

test("the packaged command works with an empty environment, as in activation", { skip: !process.env.SSH_TO_AGE_PQ }, (t) => {
  const dir = scratch(t);
  const { key, identity } = host(dir, "id");
  const packaged = (...args: string[]) => run(process.env.SSH_TO_AGE_PQ!, args, { env: {} });
  assert.equal(packaged("identity", key).stdout, `${identity}\n`);
  assert.equal(packaged("recipient", key).stdout.trim(), recipientOf(identity));
  const missing = packaged("identity", join(dir, "missing"));
  assert.deepEqual([missing.status, missing.stdout], [1, ""]);
});

test("sops-nix's installer decrypts post-quantum-only files from the machine's ssh key", { skip: !process.env.SOPS_INSTALL_SECRETS }, (t) => {
  const dir = scratch(t);
  const a = host(dir, "ssh_host_ed25519_key");
  const other = host(dir, "other");
  const mount = join(dir, "secrets.d");
  mkdirSync(mount);
  // darwin's installer skips creating a ram disk when the secret fs is marked as mounted.
  writeFileSync(join(mount, "sops-nix-secretfs"), "");
  const files = { own: [a.recipient], shared: [other.recipient, a.recipient] };
  const manifest = (names: string[]) => {
    const path = join(dir, "manifest.json");
    writeFileSync(path, JSON.stringify({
      secrets: names.map((name) => ({
        name, key: name, path: join(dir, "out", name), mode: "0400", uid: 0, gid: 0, format: "yaml",
        sopsFile: join(dir, `${name}.yaml`), restartUnits: [], reloadUnits: [],
      })),
      templates: [], placeholderBySecretName: {}, secretsMountPoint: mount, symlinkPath: join(dir, "secrets"),
      keepGenerations: 1, sshKeyPaths: [], gnupgHome: "", ageKeyFile: "", ageSshKeyPaths: [a.key],
      useTmpfs: false, userMode: true, logging: { keyImport: false, secretChanges: false },
    }));
    return path;
  };
  for (const [name, recipients] of Object.entries(files)) encrypt(dir, name, recipients);
  encrypt(dir, "foreign", [other.recipient]);
  // the environment modules/secrets/default.nix gives the installer, as sops-nix exports it.
  const install = (names: string[], keyCommand?: string) =>
    run(process.env.SOPS_INSTALL_SECRETS!, ["-ignore-passwd", manifest(names)], {
      env: { HOME: "/var/empty", PATH: process.env.PATH!, XDG_RUNTIME_DIR: dir, ...(keyCommand ? { SOPS_AGE_KEY_CMD: keyCommand } : {}) },
    });
  const tool = process.env.SSH_TO_AGE_PQ ?? `'${process.execPath}' '${script}'`;
  const wired = `${tool} identity ${a.key}`;

  const all = install(Object.keys(files), wired);
  assert.equal(all.status, 0, all.stderr);
  for (const name of Object.keys(files)) assert.equal(readFileSync(join(dir, "secrets", name), "utf8"), `plaintext-${name}`);

  // the classical identity the installer itself converts from the same key opens nothing.
  assert.notEqual(install(["own"]).status, 0);
  // the lockout the guard exists to prevent: a file the machine is not a recipient of fails the whole installation.
  assert.notEqual(install(["own", "foreign"], wired).status, 0);
  // a machine that cannot read its key fails too, rather than installing a subset.
  assert.notEqual(install(["own"], `${tool} identity ${join(dir, "missing")}`).status, 0);
});
