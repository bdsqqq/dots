#!/usr/bin/env node
// derive a post-quantum age identity (AGE-SECRET-KEY-PQ-1...) from an
// unencrypted OpenSSH ed25519 private key file, and manage the recipients
// that follow from it. design, threat model and migration: ./README.md.
//
// why the seed and not the public key: ssh-to-age builds an X25519 key from
// the ed25519 *scalar*, which a quantum attacker recovers from the public key.
// the 32-byte *seed* sits behind SHA-512, which shor's algorithm does not
// invert, so a KDF over the seed stays secret as long as the key file does.
// this is reasoning, not a standardized construction.
//
// FROZEN: LABEL and the KDF must never change, or every secret encrypted to a
// derived recipient becomes undecryptable. ssh-to-age-pq.test.ts pins both
// with a known-answer vector.
import { spawnSync } from "node:child_process";
import { hkdfSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const LABEL = "ssh-to-age-pq v1: ed25519 seed -> age mlkem768x25519";
export const CANARY = "modules/secrets/pq-canary.sops.yaml";

const USAGE = `usage: ssh-to-age-pq <command> [options] [keyfile...]

  identity [--optional]   print the AGE-SECRET-KEY-PQ-1 identity of each key file.
                          --optional: warn and skip a key that cannot be used
                          instead of failing (for SOPS_AGE_KEY_CMD).
  recipient               print the age1pq1 recipient of each key file.
  check [--sops-config FILE] [--canary FILE]
                          verify each key file's recipient is listed in
                          .sops.yaml and can decrypt the canary by itself.
  status                  classify every tracked sops file by its recipients.

keyfile defaults to ~/.ssh/id_ed25519. check and status run from the repo root.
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

/** age recipients a sops file is encrypted to, read from its metadata (yaml or json). pgp and kms keys are not read. */
export function fileRecipients(text: string): string[] {
  return [...text.matchAll(/["']?recipient["']?\s*:\s*["']?(age1[0-9a-z]+|ssh-[a-z0-9-]+)/g)].map((m) => m[1]!);
}

export type Protection = "pq" | "mixed" | "classical";

/** a file is as weak as its weakest recipient: one classical recipient exposes the data key. */
export function classify(recipients: string[]): Protection {
  const pq = recipients.filter((r) => r.startsWith("age1pq1")).length;
  return pq === 0 ? "classical" : pq === recipients.length ? "pq" : "mixed";
}

/** decrypt `file` with `identity` as the only identity sops can find. */
function decryptsAlone(file: string, identity: string): string | null {
  const home = mkdtempSync(join(tmpdir(), "ssh-to-age-pq-"));
  try {
    const out = spawnSync("sops", ["decrypt", file], {
      encoding: "utf8",
      // an empty home hides keys.txt and ~/.ssh from sops; nothing else is inherited.
      env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, SOPS_AGE_KEY: identity },
    });
    if (out.error) return out.error.message;
    return out.status === 0 ? null : out.stderr.trim().split("\n")[0] || `sops exited ${out.status}`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function check(keyfiles: string[], sopsConfig: string, canary: string, log: (line: string) => void): boolean {
  const keys = sopsConfigKeys(readFileSync(sopsConfig, "utf8"));
  const canaryRecipients = existsSync(canary) ? fileRecipients(readFileSync(canary, "utf8")) : null;
  let ok = true;
  const fail = (line: string) => { ok = false; log(`FAIL ${line}`); };
  if (canaryRecipients && classify(canaryRecipients) !== "pq") fail(`${canary} has a classical recipient, so decrypting it proves nothing`);
  for (const keyfile of keyfiles) {
    const identity = deriveIdentity(readFileSync(keyfile, "utf8"));
    const recipient = recipientOf(identity);
    const anchors = [...keys].filter(([, r]) => r === recipient).map(([name]) => name);
    if (anchors.length === 0) {
      fail(`${keyfile}: recipient is not in ${sopsConfig}. add under keys:\n  - &<name>_pq ${recipient}`);
      continue;
    }
    log(`ok   ${keyfile}: listed in ${sopsConfig} as ${anchors.map((a) => `&${a}`).join(", ")}`);
    if (!canaryRecipients) fail(`${canary} not found; run from the repo root`);
    else if (!canaryRecipients.includes(recipient)) fail(`${keyfile}: ${canary} is not encrypted to &${anchors[0]} yet. add it to the canary rule, then: sops updatekeys ${canary}`);
    else {
      const error = decryptsAlone(canary, identity);
      if (error) fail(`${keyfile}: could not decrypt ${canary}: ${error}`);
      else log(`ok   ${keyfile}: decrypts ${canary} with the derived identity alone`);
    }
  }
  return ok;
}

function status(log: (line: string) => void): void {
  const grep = spawnSync("git", ["grep", "-lzIE", "recipient[\"']?: *[\"']?(age1|ssh-)"], { encoding: "utf8" });
  if (grep.error || grep.status! > 1) throw new Error(`git grep failed: ${grep.error?.message ?? grep.stderr.trim()}`);
  const count: Record<Protection, number> = { pq: 0, mixed: 0, classical: 0 };
  for (const file of grep.stdout.split("\0").filter(Boolean).sort()) {
    const recipients = fileRecipients(readFileSync(file, "utf8"));
    if (recipients.length === 0) continue;
    const kind = classify(recipients);
    count[kind]++;
    const pq = recipients.filter((r) => r.startsWith("age1pq1")).length;
    log(`${kind.padEnd(9)} ${file} (${pq} pq, ${recipients.length - pq} classical)`);
  }
  log(`\n${count.pq} pq, ${count.mixed} mixed, ${count.classical} classical. "mixed" is as exposed as "classical".`);
  log(`"pq" only describes recipients: the file also needs \`sops rotate\` and a rotated credential (modules/secrets/README.md).`);
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | true>();
  const keyfiles: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--optional") flags.set(arg, true);
    else if (arg === "--sops-config" || arg === "--canary") flags.set(arg, rest[++i] ?? "");
    else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else keyfiles.push(arg);
  }
  if (keyfiles.length === 0) keyfiles.push(join(homedir(), ".ssh", "id_ed25519"));
  const out = (line: string) => void process.stdout.write(`${line}\n`);

  if (command === "identity" || command === "recipient") {
    for (const keyfile of keyfiles) {
      try {
        const identity = deriveIdentity(readFileSync(keyfile, "utf8"));
        out(command === "identity" ? identity : recipientOf(identity));
      } catch (e) {
        if (!flags.has("--optional")) throw new Error(`${keyfile}: ${(e as Error).message}`);
        process.stderr.write(`ssh-to-age-pq: skipping ${keyfile}: ${(e as Error).message}\n`);
      }
    }
    return 0;
  }
  if (command === "check") {
    return check(keyfiles, (flags.get("--sops-config") as string) ?? ".sops.yaml", (flags.get("--canary") as string) ?? CANARY, out) ? 0 : 1;
  }
  if (command === "status") {
    status(out);
    return 0;
  }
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
