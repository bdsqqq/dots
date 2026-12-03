// needs age >= 1.3, sops >= 3.12, ssh-to-age and ssh-keygen on PATH.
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
  classify,
  deriveIdentity,
  fileRecipients,
  identityFromSeed,
  readEd25519Seed,
  recipientOf,
  sopsConfigKeys,
} from "./ssh-to-age-pq.ts";

const script = fileURLToPath(new URL("./ssh-to-age-pq.ts", import.meta.url));
const canary = fileURLToPath(new URL("./pq-canary.sops.yaml", import.meta.url));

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

/** a key file for a random seed, with its pq identity and both recipients. */
function host(dir: string, name: string) {
  const key = join(dir, name);
  writeFileSync(key, opensshKey(randomBytes(32)), { mode: 0o600 });
  const identity = deriveIdentity(readFileSync(key, "utf8"));
  // the classical recipient sops-nix derives from the same key today.
  const classical = ok("age-keygen", ["-y"], { input: ok("ssh-to-age", ["-private-key", "-i", key]) }).trim();
  return { key, identity, recipient: recipientOf(identity), classical };
}

function encrypt(dir: string, name: string, recipients: string[], body = `${name}: plaintext-${name}\n`): string {
  const plain = join(dir, `${name}.plain.yaml`);
  writeFileSync(plain, body);
  const file = join(dir, `${name}.yaml`);
  writeFileSync(file, ok("sops", ["encrypt", "--age", recipients.join(","), plain], { cwd: dir }));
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

test("identity fails on an unusable key unless --optional, which skips it", (t) => {
  const dir = scratch(t);
  const { key, identity } = host(dir, "id");
  const missing = join(dir, "missing");

  const strict = cli(["identity", missing, key]);
  assert.equal(strict.status, 1);
  assert.equal(strict.stdout, "");
  assert.match(strict.stderr, /missing: ENOENT/);

  const optional = cli(["identity", "--optional", missing, key]);
  assert.equal(optional.status, 0, optional.stderr);
  assert.equal(optional.stdout, `${identity}\n`);
  assert.match(optional.stderr, /skipping .*missing/);

  assert.equal(cli(["recipient", key]).stdout.trim(), recipientOf(identity));
  assert.equal(cli(["frobnicate"]).status, 2);
});

test("sops gains the derived identity from SOPS_AGE_KEY_CMD without losing its other identities", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const keys = join(dir, "keys.txt");
  writeFileSync(keys, ok("ssh-to-age", ["-private-key", "-i", a.key]));
  const classical = encrypt(dir, "classical", [a.classical]);
  const mixed = encrypt(dir, "mixed", [a.classical, a.recipient]);
  const pq = encrypt(dir, "pq", [a.recipient]);
  const command = `'${process.execPath}' '${script}' identity --optional`;

  // today's state plus the new wiring: classical files decrypt whatever the key command does.
  for (const keyCommand of [`${command} '${a.key}'`, `${command} '${join(dir, "missing")}'`, "/nonexistent/ssh-to-age-pq"]) {
    const out = sops(dir, ["decrypt", classical], { SOPS_AGE_KEY_FILE: keys, SOPS_AGE_KEY_CMD: keyCommand });
    assert.equal(out.status, 0, `${keyCommand}: ${out.stderr}`);
    assert.match(out.stdout, /plaintext-classical/);
  }

  // a pq-only file needs the derived identity; the classical one alone cannot open it.
  assert.notEqual(sops(dir, ["decrypt", pq], { SOPS_AGE_KEY_FILE: keys }).status, 0);
  const derived = sops(dir, ["decrypt", pq], { SOPS_AGE_KEY_FILE: keys, SOPS_AGE_KEY_CMD: `${command} '${a.key}'` });
  assert.equal(derived.status, 0, derived.stderr);
  assert.match(derived.stdout, /plaintext-pq/);

  // dual-recipient transition: either identity alone opens a mixed file.
  assert.equal(sops(dir, ["decrypt", mixed], { SOPS_AGE_KEY_FILE: keys }).status, 0);
  assert.equal(sops(dir, ["decrypt", mixed], { SOPS_AGE_KEY_CMD: `${command} '${a.key}'` }).status, 0);

  assert.deepEqual([classical, mixed, pq].map((f) => classify(fileRecipients(readFileSync(f, "utf8")))), ["classical", "mixed", "pq"]);
  // an age recipient given as an ssh public key is classical too.
  const stanza = (recipient: string) => ["- recipient", `${recipient}\n`].join(": "); // not a literal `status` would list
  assert.equal(classify(fileRecipients(stanza(a.recipient) + stanza("ssh-ed25519 AAAA"))), "mixed");
});

test("check passes only when the key is listed in .sops.yaml and opens a pq-only canary by itself", (t) => {
  const dir = scratch(t);
  const a = host(dir, "a");
  const b = host(dir, "b");
  const config = join(dir, ".sops.yaml");
  const check = (...keys: string[]) => cli(["check", "--sops-config", config, "--canary", join(dir, "canary.yaml"), ...keys], { cwd: dir });
  const listed = `keys:\n  - &host_a ${a.classical}\n  - &host_a_pq ${a.recipient} # derived\n`;
  writeFileSync(config, listed);
  assert.deepEqual([...sopsConfigKeys(listed).keys()], ["host_a", "host_a_pq"]);

  encrypt(dir, "canary", [a.recipient]);
  const pass = check(a.key);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /listed in .* as &host_a_pq/);
  assert.match(pass.stdout, /decrypts .* with the derived identity alone/);

  const unlisted = check(a.key, b.key);
  assert.equal(unlisted.status, 1);
  assert.match(unlisted.stdout, new RegExp(`FAIL .*b: recipient is not in .*\\n  - &<name>_pq ${b.recipient}`));

  writeFileSync(config, `${listed}  - &host_b_pq ${b.recipient}\n`);
  const notYetEncrypted = check(b.key);
  assert.equal(notYetEncrypted.status, 1);
  assert.match(notYetEncrypted.stdout, /not encrypted to &host_b_pq yet.*sops updatekeys/);

  encrypt(dir, "canary", [a.recipient, a.classical]);
  const weakened = check(a.key);
  assert.equal(weakened.status, 1);
  assert.match(weakened.stdout, /has a classical recipient/);
});

test("the committed canary has no classical recipient", () => {
  const recipients = fileRecipients(readFileSync(canary, "utf8"));
  assert.ok(recipients.length > 0);
  assert.equal(classify(recipients), "pq");
});

test("the packaged command only starts node for stanzas a pq identity can open", { skip: !process.env.SSH_TO_AGE_PQ }, (t) => {
  const dir = scratch(t);
  const { key, identity } = host(dir, "id");
  const packaged = (recipient?: string) =>
    run(process.env.SSH_TO_AGE_PQ!, ["identity", "--optional", key], { env: recipient ? { SOPS_AGE_RECIPIENT: recipient } : {} });
  // sops names the recipient of the stanza it is trying; the environment is otherwise empty, as in activation.
  assert.deepEqual([packaged("age1qepnuljq").status, packaged("age1qepnuljq").stdout], [0, ""]);
  assert.equal(packaged("age1pq1yw5gpkmp").stdout, `${identity}\n`);
  assert.equal(packaged().stdout, `${identity}\n`);
  assert.equal(run(process.env.SSH_TO_AGE_PQ!, ["recipient", key], { env: {} }).stdout.trim(), recipientOf(identity));
});

test("sops-nix's installer decrypts classical, mixed and pq-only files from one ssh key", { skip: !process.env.SOPS_INSTALL_SECRETS }, (t) => {
  const dir = scratch(t);
  const a = host(dir, "ssh_host_ed25519_key");
  const mount = join(dir, "secrets.d");
  mkdirSync(mount);
  // darwin's installer skips creating a ram disk when the secret fs is marked as mounted.
  writeFileSync(join(mount, "sops-nix-secretfs"), "");
  const files = { classical: [a.classical], mixed: [a.classical, a.recipient], pq: [a.recipient] };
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
  // the environment modules/secrets/default.nix gives the installer, as sops-nix exports it on linux.
  const install = (names: string[], keyCommand?: string) =>
    run(process.env.SOPS_INSTALL_SECRETS!, ["-ignore-passwd", manifest(names)], {
      env: { HOME: "/var/empty", PATH: process.env.PATH!, XDG_RUNTIME_DIR: dir, ...(keyCommand ? { SOPS_AGE_KEY_CMD: keyCommand } : {}) },
    });
  const wired = `${process.env.SSH_TO_AGE_PQ ?? `'${process.execPath}' '${script}'`} identity --optional ${a.key}`;

  const all = install(Object.keys(files), wired);
  assert.equal(all.status, 0, all.stderr);
  for (const name of Object.keys(files)) assert.equal(readFileSync(join(dir, "secrets", name), "utf8"), `plaintext-${name}`);

  // without the wiring the installer still handles everything a host decrypts today, and only that.
  assert.equal(install(["classical", "mixed"]).status, 0);
  assert.notEqual(install(["pq"]).status, 0);
  // a key command that cannot run leaves classical decryption alone.
  assert.equal(install(["classical", "mixed"], "/nonexistent/ssh-to-age-pq identity").status, 0);
});
