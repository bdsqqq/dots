#!/usr/bin/env node
// derive a post-quantum age identity (AGE-SECRET-KEY-PQ-1...) from an
// unencrypted OpenSSH ed25519 private key file. every sops recipient in this
// repo is such an identity's public half. design and threat model: ./README.md.
//
// why the seed and not the public key: ssh-to-age builds an X25519 key from
// the ed25519 *scalar*, which a quantum attacker recovers from the public key.
// the 32-byte *seed* sits behind SHA-512, which shor's algorithm does not
// invert, so a KDF over the seed stays secret as long as the key file does.
// this is reasoning, not a standardized construction.
//
// FROZEN: LABEL and the KDF must never change, or every secret in the repo
// becomes undecryptable. ssh-to-age-pq.test.ts pins both with a known-answer
// vector.
import { spawnSync } from "node:child_process";
import { hkdfSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const LABEL = "ssh-to-age-pq v1: ed25519 seed -> age mlkem768x25519";

const USAGE = `usage: ssh-to-age-pq <command> [keyfile...]

  identity    print the AGE-SECRET-KEY-PQ-1 identity of each key file.
              this is what SOPS_AGE_KEY_CMD runs.
  recipient   print the age1pq1 recipient of each key file, for .sops.yaml.
  check       from the repo root: verify each key file's recipient is listed
              in .sops.yaml and that its identity, with no other, decrypts
              every file encrypted to it. prints no secret.

keyfile defaults to ~/.ssh/id_ed25519.
`;

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}

/** bech32 (not bech32m), as age uses. */
export function bech32Encode(hrp: string, data: Uint8Array): string {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of data) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  const expanded = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((w) => CHARSET[w]).join("")}`;
}

/** extract the 32-byte ed25519 seed from an unencrypted openssh-key-v1 file. */
export function readEd25519Seed(pem: string): Uint8Array {
  const b64 = pem.split("\n").filter((l) => l && !l.startsWith("-----")).join("");
  const raw = Buffer.from(b64, "base64");
  const magic = Buffer.from("openssh-key-v1\0");
  if (!raw.subarray(0, magic.length).equals(magic)) throw new Error("not an openssh-key-v1 file");
  let p = magic.length;
  const u32 = (buf: Buffer, at: number) => buf.readUInt32BE(at);
  const str = (buf: Buffer, at: number) => {
    const n = u32(buf, at);
    return { value: buf.subarray(at + 4, at + 4 + n), next: at + 4 + n };
  };
  const cipher = str(raw, p); p = cipher.next;
  if (cipher.value.toString() !== "none") throw new Error("key is passphrase-encrypted; seed unavailable");
  p = str(raw, p).next; // kdf name
  p = str(raw, p).next; // kdf options
  if (u32(raw, p) !== 1) throw new Error("expected exactly one key");
  p += 4;
  p = str(raw, p).next; // public blob
  const priv = str(raw, p).value;
  if (u32(priv, 0) !== u32(priv, 4)) throw new Error("check ints differ");
  let q = 8;
  const type = str(priv, q); q = type.next;
  // sk-ssh-ed25519 (hardware) keys hold a handle, not a seed, and stop here.
  if (type.value.toString() !== "ssh-ed25519") throw new Error(`unsupported key type ${type.value.toString()}`);
  const pub = str(priv, q); q = pub.next;
  const sk = str(priv, q).value;
  if (sk.length !== 64 || !sk.subarray(32).equals(pub.value)) throw new Error("unexpected ed25519 private layout");
  return new Uint8Array(sk.subarray(0, 32));
}

/** the frozen derivation: HKDF-SHA256(salt = empty, ikm = seed, info = LABEL) -> 32 bytes. */
export function identityFromSeed(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error("ed25519 seed must be 32 bytes");
  const okm = new Uint8Array(hkdfSync("sha256", seed, new Uint8Array(0), LABEL, 32));
  return bech32Encode("age-secret-key-pq-", okm).toUpperCase();
}

export function deriveIdentity(pem: string): string {
  return identityFromSeed(readEd25519Seed(pem));
}

/** age owns the public half; the identity goes in on stdin and never touches disk. */
export function recipientOf(identity: string): string {
  const out = spawnSync("age-keygen", ["-y"], { input: `${identity}\n`, encoding: "utf8" });
  if (out.error || out.status !== 0) throw new Error(`age-keygen -y failed (age >= 1.3 is required): ${out.error?.message ?? out.stderr.trim()}`);
  return out.stdout.trim();
}

/** `- &anchor age1...` entries of a .sops.yaml `keys:` list, by anchor name. */
export function sopsConfigKeys(yaml: string): Map<string, string> {
  const keys = new Map<string, string>();
  for (const m of yaml.matchAll(/^\s*-\s*&(\S+)\s+(age1[0-9a-z]+)\s*(?:#.*)?$/gm)) keys.set(m[1]!, m[2]!);
  return keys;
}

/** what a sops file's metadata says: the names directly under its `sops` key, and its age recipients. */
export type SopsFile = { metadata: string[]; recipients: string[] };

const NOT_AS_WRITTEN = "holds sops ciphertext but is not laid out the way sops writes it, so its recipients cannot be read";
// how sops spells every value it encrypts, and its mac. assembled so that this file does not hold the marker itself.
const CIPHERTEXT = ["ENC[", "AES256_GCM,"].join("");
// a wrapped data key: age's armor around at least one line of base64.
const ENVELOPE = /^-----BEGIN AGE ENCRYPTED FILE-----\n(?:[A-Za-z0-9+/]+={0,2}\n)+-----END AGE ENCRYPTED FILE-----\n?$/;

/** yaml exactly as sops writes it: lf line ends and one block-style `sops:` mapping, last in the file. */
function readSopsYaml(text: string): SopsFile | string {
  const parts = text.split(/^sops:[ \t]*\n/m);
  if (text.includes("\r") || parts.length !== 2) return NOT_AS_WRITTEN;
  const lines = parts[1]!.replace(/\n+$/, "").split("\n");
  const indent = /^ +/.exec(lines[0]!)?.[0];
  if (!indent) return NOT_AS_WRITTEN;
  const metadata: string[] = [];
  // one per `-` entry under `age`: who it is for, and the lines of its wrapped key.
  const entries: { indent: number; recipient?: string; enc: string[] }[] = [];
  for (const line of lines) {
    // anything at a shallower indent would be data after the block, or a second document.
    if (!line.startsWith(indent)) return NOT_AS_WRITTEN;
    const rest = line.slice(indent.length);
    if (!rest.startsWith(" ")) {
      const key = /^([A-Za-z_]+):/.exec(rest)?.[1];
      if (!key) return NOT_AS_WRITTEN;
      metadata.push(key);
    } else if (metadata.at(-1) === "age") {
      // an entry is `- key: value` with its second key aligned under the first. anything deeper is the
      // `enc` block's text, even when it reads like a key, so it can only fail the envelope test below.
      const dash = /^( +)- /.exec(rest)?.[1];
      if (dash !== undefined) entries.push({ indent: dash.length + 2, enc: [] });
      const entry = entries.at(-1);
      if (!entry) return NOT_AS_WRITTEN;
      const field = dash !== undefined ? rest.slice(entry.indent) : rest.startsWith(" ".repeat(entry.indent)) && rest[entry.indent] !== " " ? rest.slice(entry.indent) : null;
      const recipient = field === null ? undefined : /^recipient: (.+)$/.exec(field)?.[1];
      if (recipient) entry.recipient = recipient;
      else if (field !== "enc: |") entry.enc.push(rest.trim());
    }
  }
  // a file cut off before its mac, or a recipient that is named but has no whole wrapped key, cannot be decrypted.
  if (!metadata.includes("mac") || entries.some((entry) => !entry.recipient || !ENVELOPE.test(`${entry.enc.join("\n")}\n`))) return NOT_AS_WRITTEN;
  return { metadata, recipients: entries.map((entry) => entry.recipient!) };
}

function readSopsJson(text: string): SopsFile | string {
  try {
    const sops = JSON.parse(text).sops;
    const age: { recipient?: unknown; enc?: unknown }[] = Array.isArray(sops.age) ? sops.age : [];
    if (typeof sops.mac !== "string" || age.some((entry) => typeof entry?.recipient !== "string" || typeof entry.enc !== "string" || !ENVELOPE.test(entry.enc))) return NOT_AS_WRITTEN;
    return { metadata: Object.keys(sops), recipients: age.map((entry) => entry.recipient as string) };
  } catch {
    return NOT_AS_WRITTEN;
  }
}

/**
 * read `text` as sops would, choosing the format by the file name: yaml for
 * .yaml and .yml, json for everything else. null when the file holds no sops
 * ciphertext. a string names the problem when it does but this reader cannot
 * vouch for its metadata: recipients must come from the metadata alone, never
 * from a pattern that could also match the file's data, and a file is never
 * skipped because its name or layout is unusual or because it is incomplete.
 *
 * this reads structure. it cannot tell whether a wrapped key or a value is
 * intact: only decrypting with the key does (`ssh-to-age-pq check`).
 */
export function readSopsFile(path: string, text: string): SopsFile | string | null {
  const yaml = /\.ya?ml$/.test(path);
  // what parses as sops metadata is a sops file whatever its values look like. the marker also catches
  // what no longer parses, such as a truncated copy.
  let metadata = yaml && /^sops:[ \t]*$/m.test(text) && /^ +(age|mac):/m.test(text);
  if (!yaml && /^\s*\{/.test(text)) {
    try {
      const sops = JSON.parse(text)?.sops;
      metadata = typeof sops === "object" && sops !== null && ("age" in sops || "mac" in sops);
    } catch {
      // not json: the marker decides.
    }
  }
  if (!metadata && !text.includes(CIPHERTEXT)) return null;
  if (yaml) return readSopsYaml(text);
  if (/\.(env|ini)$/.test(path)) return "is a sops dotenv or ini file. only yaml and json are supported here";
  return readSopsJson(text);
}

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", ".direnv"]);

/** every regular file under `root`, as a path relative to it. */
export function treeFiles(root: string, dir = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...treeFiles(root, path));
    } else if (entry.isFile()) files.push(path);
  }
  return files.sort();
}

/** the sops files under `root`, and the files that hold sops ciphertext this reader refuses, with the reason. */
export function sopsFiles(root: string): { files: Map<string, SopsFile>; refused: Map<string, string> } {
  const files = new Map<string, SopsFile>();
  const refused = new Map<string, string>();
  for (const path of treeFiles(root)) {
    const file = readSopsFile(path, readFileSync(join(root, path), "latin1"));
    if (typeof file === "string") refused.set(path, file);
    else if (file) files.set(path, file);
  }
  return { files, refused };
}

/** decrypt `file` with `identity` as the only identity sops can find. the plaintext is discarded. */
function decryptsAlone(file: string, identity: string): string | null {
  const home = mkdtempSync(join(tmpdir(), "ssh-to-age-pq-"));
  try {
    const out = spawnSync("sops", ["decrypt", file], {
      encoding: "utf8",
      // an empty home hides any other key from sops; nothing else is inherited.
      env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, SOPS_AGE_KEY: identity },
    });
    if (out.error) return out.error.message;
    return out.status === 0 ? null : out.stderr.trim().split("\n")[0] || `sops exited ${out.status}`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function check(keyfiles: string[], log: (line: string) => void): boolean {
  const keys = sopsConfigKeys(readFileSync(".sops.yaml", "utf8"));
  const { files, refused } = sopsFiles(".");
  let ok = true;
  const fail = (line: string) => { ok = false; log(`FAIL ${line}`); };
  for (const [path, reason] of refused) fail(`${path} ${reason}`);
  for (const keyfile of keyfiles) {
    const identity = deriveIdentity(readFileSync(keyfile, "utf8"));
    const recipient = recipientOf(identity);
    const anchors = [...keys].filter(([, r]) => r === recipient).map(([name]) => `&${name}`);
    if (anchors.length === 0) {
      fail(`${keyfile}: its recipient is not in .sops.yaml. add under keys:\n  - &<name> ${recipient}`);
      continue;
    }
    log(`ok   ${keyfile}: listed in .sops.yaml as ${anchors.join(", ")}`);
    const mine = [...files].filter(([, file]) => file.recipients.includes(recipient)).map(([path]) => path);
    if (mine.length === 0) {
      fail(`${keyfile}: no file is encrypted to ${anchors[0]}. add it to a rule in .sops.yaml, then: sops updatekeys <file>`);
      continue;
    }
    const errors = mine.map((path) => [path, decryptsAlone(path, identity)] as const).filter(([, error]) => error);
    for (const [path, error] of errors) fail(`${keyfile}: cannot decrypt ${path}: ${error}`);
    if (errors.length === 0) log(`ok   ${keyfile}: decrypts all ${mine.length} files encrypted to ${anchors[0]} with the derived identity alone`);
  }
  return ok;
}

function main(argv: string[]): number {
  const [command, ...keyfiles] = argv;
  const option = keyfiles.find((arg) => arg.startsWith("-"));
  if (option) throw new Error(`unknown option ${option}\n${USAGE}`);
  if (keyfiles.length === 0) keyfiles.push(join(homedir(), ".ssh", "id_ed25519"));
  const out = (line: string) => void process.stdout.write(`${line}\n`);

  if (command === "identity" || command === "recipient") {
    // all or nothing: a key that cannot be used fails the command, and with it the decryption that asked.
    const identities = keyfiles.map((keyfile) => {
      try {
        return deriveIdentity(readFileSync(keyfile, "utf8"));
      } catch (e) {
        throw new Error(`${keyfile}: ${(e as Error).message}`);
      }
    });
    for (const identity of identities) out(command === "identity" ? identity : recipientOf(identity));
    return 0;
  }
  if (command === "check") return check(keyfiles, out) ? 0 : 1;
  process.stderr.write(USAGE);
  return command === "--help" || command === "help" ? 0 : 2;
}

// node resolves symlinks for import.meta.url but not for argv, so compare real paths.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`ssh-to-age-pq: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
