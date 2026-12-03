#!/usr/bin/env node
// the lockout guard. it fails when a change would leave a machine unable to
// decrypt a file it installs, or would bring a classical recipient back.
// checks.sops-recipients runs it against every host's evaluated configuration.
//
// it reads recipients, not keys: it cannot tell whether a recipient really
// belongs to the machine that claims it. `ssh-to-age-pq check` on the machine
// does that.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sopsConfigKeys, sopsFiles, treeFiles } from "./ssh-to-age-pq.ts";

/** .sops.yaml as a yaml parser reads it, aliases resolved. */
export type SopsConfig = { keys?: unknown; creation_rules?: unknown };
/** per reader (a host, CI, the owner's wrappers): the `keys:` name it decrypts as, and the sops files it reads. */
export type Hosts = Record<string, { recipient: string; files: string[] }>;

const POST_QUANTUM = /^age1pq1[0-9a-z]+$/;
// the only metadata a file may carry. anything else is a key the recipient
// comparison would not see (kms, pgp, hckms...), a second key group, or a
// setting that leaves values unencrypted.
const METADATA = new Set(["age", "lastmodified", "mac", "unencrypted_suffix", "version"]);
type Rule = { regex: RegExp; source: string; recipients: string[] };

function rules(config: SopsConfig, known: Set<string>, error: (line: string) => void): Rule[] {
  if (!Array.isArray(config.creation_rules) || config.creation_rules.length === 0) {
    error(".sops.yaml has no creation_rules");
    return [];
  }
  const parsed: Rule[] = [];
  for (const [index, rule] of config.creation_rules.entries()) {
    const source = typeof rule?.path_regex === "string" ? rule.path_regex : "";
    const name = `.sops.yaml rule ${index + 1} (${source || "no path_regex"})`;
    const unknown = Object.keys(rule ?? {}).filter((key) => key !== "path_regex" && key !== "key_groups");
    if (!source || unknown.length > 0) error(`${name}: expected only path_regex and key_groups${unknown.length ? `, found ${unknown.join(", ")}` : ""}`);
    const groups = Array.isArray(rule?.key_groups) ? rule.key_groups : [];
    const group = groups[0] ?? {};
    const recipients: string[] = Array.isArray(group.age) ? group.age : [];
    if (groups.length !== 1 || Object.keys(group).some((key) => key !== "age") || recipients.length === 0)
      error(`${name}: expected one key group holding only age recipients`);
    for (const recipient of recipients) if (!known.has(recipient)) error(`${name}: a recipient is not one of the keys: at the top of the file`);
    if (new Set(recipients).size !== recipients.length) error(`${name}: a recipient is listed twice`);
    let regex = /(?!)/;
    try {
      regex = new RegExp(source);
    } catch {
      error(`${name}: path_regex does not compile`);
    }
    parsed.push({ regex, source, recipients });
  }
  return parsed;
}

/** every problem found; an empty list means the tree is consistent. */
export function audit(root: string, configText: string, config: SopsConfig, hosts: Hosts): string[] {
  const errors: string[] = [];
  const error = (line: string) => void errors.push(line);

  const anchors = sopsConfigKeys(configText);
  const keys: string[] = Array.isArray(config.keys) ? config.keys : [];
  if (keys.length === 0) error(".sops.yaml has no keys");
  // the names come from a line pattern and the values from the yaml parser: they must describe the same list.
  if (JSON.stringify([...anchors.values()]) !== JSON.stringify(keys)) error(".sops.yaml keys: every entry must be one line of the form `- &name age1pq1...`");
  for (const [name, recipient] of anchors) if (!POST_QUANTUM.test(recipient)) error(`.sops.yaml key &${name} is not a post-quantum recipient (age1pq1...)`);
  if (new Set(keys).size !== keys.length) error(".sops.yaml lists the same recipient under two names");
  const nameOf = new Map([...anchors].map(([name, recipient]) => [recipient, `&${name}`]));
  const names = (recipients: string[]) => recipients.map((r) => nameOf.get(r) ?? `${r.slice(0, 16)}…`).sort().join(", ") || "none";

  const creationRules = rules(config, new Set(keys), error);
  const ruleFor = (path: string) => creationRules.find((rule) => rule.regex.test(path));

  const { files: encrypted, refused } = sopsFiles(root);
  if (encrypted.size === 0) error(`no sops file found under ${root}`);
  for (const [path, reason] of refused) error(`${path}: ${reason}`);
  for (const [path, { metadata, recipients }] of encrypted) {
    const classical = recipients.filter((r) => !POST_QUANTUM.test(r));
    if (classical.length > 0) error(`${path}: ${classical.length} classical recipient(s). every recipient must be age1pq1...`);
    const unknown = metadata.filter((key) => !METADATA.has(key));
    if (unknown.length > 0) error(`${path}: sops metadata this guard does not allow: ${unknown.join(", ")}. only one group of age recipients is supported`);
    const rule = ruleFor(path);
    if (!rule) {
      error(`${path}: no creation rule in .sops.yaml matches it`);
      continue;
    }
    if ([...recipients].sort().join() !== [...rule.recipients].sort().join())
      error(`${path}: encrypted to ${names(recipients)}, but its rule (${rule.source}) says ${names(rule.recipients)}. run: sops updatekeys ${path}`);
  }
  // a file that a rule covers must not sit in the tree as plaintext.
  for (const path of treeFiles(root)) if (!encrypted.has(path) && !refused.has(path) && ruleFor(path)) error(`${path}: matches a creation rule but is not sops-encrypted`);

  if (Object.keys(hosts).length === 0) error("no reader was given");
  for (const [host, { recipient: name, files }] of Object.entries(hosts)) {
    const recipient = anchors.get(name);
    if (!recipient) {
      error(`${host}: its recipient is "${name}", which is not under keys: in .sops.yaml`);
      continue;
    }
    for (const path of files) {
      const file = encrypted.get(path);
      if (!file) error(`${host}: reads ${path}, which is not a sops file in this tree`);
      else if (!file.recipients.includes(recipient)) error(`${host}: reads ${path}, which is not encrypted to &${name}, so it could not decrypt it`);
    }
  }
  return errors;
}

function main(argv: string[]): number {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) args.set(argv[i]!, argv[i + 1] ?? "");
  const need = (name: string) => {
    const value = args.get(name);
    if (!value) throw new Error(`usage: check-recipients --root DIR --sops-config-json FILE --hosts FILE (missing ${name})`);
    return value;
  };
  const root = need("--root");
  const hosts: Hosts = JSON.parse(readFileSync(need("--hosts"), "utf8"));
  const errors = audit(root, readFileSync(`${root}/.sops.yaml`, "utf8"), JSON.parse(readFileSync(need("--sops-config-json"), "utf8")), hosts);
  for (const line of errors) process.stderr.write(`FAIL ${line}\n`);
  if (errors.length > 0) return 1;
  const installs = Object.values(hosts).reduce((n, host) => n + host.files.length, 0);
  process.stdout.write(`ok   ${sopsFiles(root).files.size} sops files match their rules with post-quantum recipients only; ${Object.keys(hosts).length} readers can decrypt the ${installs} files they read\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`check-recipients: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
