// needs only node. the trees are synthetic: the guard reads sops metadata and never decrypts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { audit, type Hosts, type SopsConfig } from "./check-recipients.ts";

const OWNER = "age1pq1owner";
const RELAY = "age1pq1relay";
const LAB = "age1pq1lab";
const CLASSICAL = "age1j2lyxxhxj0g2fw05h8c856fjxy2f0salxlk78pwglpv2nxjm3ptsgxcce4";

// assembled, so that this file does not itself contain what the guard recognizes as sops ciphertext.
const ENC = ["ENC[", "AES256_GCM,data:x,iv:y,tag:z,type:str]"].join("");
const ARMOR = ["-----BEGIN AGE ENCRYPTED FILE-----", "eA==", "-----END AGE ENCRYPTED FILE-----"];
const age = (recipients: string[]) => recipients.flatMap((r) => [`        - enc: |`, ...ARMOR.map((line) => `            ${line}`), `          recipient: ${r}`]);
/** the layout sops writes. */
const sopsYaml = (recipients: string[], extra: string[] = []) => [`value: ${ENC}`, "sops:", ...extra, "    age:", ...age(recipients), `    mac: ${ENC}`, ""].join("\n");
const sopsJson = (recipients: string[]) => JSON.stringify({ data: ENC, sops: { age: recipients.map((recipient) => ({ recipient, enc: `${ARMOR.join("\n")}\n` })), mac: ENC } }, null, "\t");

type Tree = { keys?: Record<string, string>; rules?: [string, string[]][]; files?: Record<string, string>; hosts?: Hosts; configText?: string; config?: SopsConfig };

function run(t: TestContext, tree: Tree): string[] {
  const root = mkdtempSync(join(tmpdir(), "check-recipients-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keys = tree.keys ?? { owner: OWNER, relay: RELAY, lab: LAB };
  const rules = tree.rules ?? [["^relay/secrets\\.yaml$", [OWNER, RELAY]], ["^cookies\\.txt$", [OWNER, LAB]], ["(^|/)secrets\\.yaml$", [OWNER]]];
  const files = tree.files ?? { "relay/secrets.yaml": sopsYaml([OWNER, RELAY]), "cookies.txt": sopsJson([OWNER, LAB]), "own/secrets.yaml": sopsYaml([OWNER]) };
  const hosts = tree.hosts ?? { relay: { recipient: "relay", files: ["relay/secrets.yaml"] }, mac: { recipient: "owner", files: ["own/secrets.yaml", "cookies.txt"] } };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const configText = tree.configText ?? `keys:\n${Object.entries(keys).map(([name, value]) => `  - &${name} ${value}\n`).join("")}`;
  const config = tree.config ?? { keys: Object.values(keys), creation_rules: rules.map(([path_regex, age]) => ({ path_regex, key_groups: [{ age }] })) };
  return audit(root, configText, config, hosts);
}

const fails = (t: TestContext, tree: Tree, pattern: RegExp) => {
  const errors = run(t, tree);
  assert.ok(errors.some((line) => pattern.test(line)), `expected ${pattern}, got:\n${errors.join("\n") || "(no errors)"}`);
};

test("a consistent tree passes", (t) => {
  assert.deepEqual(run(t, {}), []);
});

test("a host that installs a file it is not a recipient of fails", (t) => {
  fails(t, { hosts: { lab: { recipient: "lab", files: ["relay/secrets.yaml"] } } }, /^lab: reads relay\/secrets\.yaml, which is not encrypted to &lab/);
  fails(t, { hosts: { lab: { recipient: "lab", files: ["gone/secrets.yaml"] } } }, /^lab: reads gone\/secrets\.yaml, which is not a sops file/);
  fails(t, { hosts: { lab: { recipient: "host_lab", files: [] } } }, /^lab: its recipient is "host_lab", which is not under keys/);
  fails(t, { hosts: {} }, /no reader was given/);
});

test("a classical recipient fails, in a file or in .sops.yaml", (t) => {
  fails(t, { files: { "own/secrets.yaml": sopsYaml([OWNER, CLASSICAL]) } }, /^own\/secrets\.yaml: 1 classical recipient/);
  fails(t, { files: { "own/secrets.yaml": sopsYaml([OWNER, "ssh-ed25519 AAAA"]) } }, /^own\/secrets\.yaml: 1 classical recipient/);
  fails(t, { keys: { owner: OWNER, old: CLASSICAL }, rules: [["(^|/)secrets\\.yaml$", [OWNER]]], files: { "own/secrets.yaml": sopsYaml([OWNER]) }, hosts: { mac: { recipient: "owner", files: [] } } }, /key &old is not a post-quantum recipient/);
});

test("metadata other than one group of age recipients fails", (t) => {
  const own = (extra: string[]) => ({ files: { "own/secrets.yaml": sopsYaml([OWNER], extra) }, hosts: { mac: { recipient: "owner", files: [] } } });
  fails(t, own(["    pgp:", "        - fp: ABCD"]), /^own\/secrets\.yaml: sops metadata this guard does not allow: pgp/);
  fails(t, own(["    hckms:", "        - key_id: x"]), /does not allow: hckms/);
  // two key groups: the names all match the rule, yet no single machine can decrypt.
  fails(t, own(["    shamir_threshold: 2", "    key_groups:", "        - age:", `            - recipient: ${OWNER}`]), /does not allow: shamir_threshold, key_groups/);
  fails(t, own(["    encrypted_regex: ^nothing$"]), /does not allow: encrypted_regex/);
  const json = JSON.parse(sopsJson([OWNER, LAB]));
  json.sops.kms = [{ arn: "x" }];
  fails(t, { files: { "cookies.txt": JSON.stringify(json), "own/secrets.yaml": sopsYaml([OWNER]) }, hosts: { mac: { recipient: "owner", files: [] } } }, /^cookies\.txt: sops metadata this guard does not allow: kms/);
  // formats whose metadata the guard cannot read are refused, not skipped.
  const other = (path: string, text: string) => ({ files: { "own/secrets.yaml": sopsYaml([OWNER]), [path]: text }, hosts: { mac: { recipient: "owner", files: [] } } });
  fails(t, other("app.env", [`TOKEN=${ENC}`, `sops_age__list_0__map_recipient=${CLASSICAL}`, `sops_mac=${ENC}`, ""].join("\n")), /^app\.env: is a sops dotenv or ini file/);
  fails(t, other("app.ini", ["[DEFAULT]", `token = ${ENC}`, "", "[sops]", `age__list_0__map_recipient = ${CLASSICAL}`, `mac = ${ENC}`, ""].join("\n")), /^app\.ini: is a sops dotenv or ini file/);
});

test("sops ciphertext that is not laid out as sops writes it is refused, whatever it says", (t) => {
  const odd = (text: string, path = "odd.yaml") => ({ files: { "own/secrets.yaml": sopsYaml([OWNER]), [path]: text }, hosts: { mac: { recipient: "owner", files: [] } } });
  const refused = (path = "odd\\.yaml") => new RegExp(`^${path}: holds sops ciphertext but is not laid out the way sops writes it`);
  // crlf line ends hid the whole metadata block from a line-based reader.
  fails(t, odd(sopsYaml([OWNER], ["    kms:", "        - arn: x"]).replaceAll("\n", "\r\n")), refused());
  // flow style: a classical recipient with no `sops:` line of its own.
  fails(t, odd([`value: ${ENC}`, `sops: {age: [{recipient: ${CLASSICAL}, enc: x}], mac: "${ENC}"}`, ""].join("\n")), refused());
  fails(t, odd(`${sopsYaml([OWNER])}after: the block\n`), refused());
  fails(t, odd(`${sopsYaml([OWNER])}---\n${sopsYaml([CLASSICAL])}`), refused());
  // a name sops would not read as yaml does not hide a classical file: a backup copy, a truncated json file.
  fails(t, odd(sopsYaml([CLASSICAL]), "legacy.yaml.bak"), refused("legacy\\.yaml\\.bak"));
  fails(t, odd(sopsYaml([CLASSICAL]), "LEGACY.YAML"), refused("LEGACY\\.YAML"));
  fails(t, odd(sopsJson([CLASSICAL]).slice(0, -3), "jar.txt"), refused("jar\\.txt"));
  // a copy cut off before the mac, at a path no rule covers.
  fails(t, odd(sopsYaml([CLASSICAL]).split("    mac:")[0]!, "notes/copy.yaml"), refused("notes/copy\\.yaml"));
  fails(t, odd(sopsJson([CLASSICAL]).split('"mac"')[0]!, "notes/jar.txt"), refused("notes/jar\\.txt"));
  // a recipient that is named but has lost its wrapped key, or part of it, cannot decrypt.
  fails(t, odd(sopsYaml([OWNER]).replace(/ +- enc: \|\n(.*\n){3} +recipient/, "        - recipient")), refused());
  fails(t, odd(sopsYaml([OWNER]).replace(/ +eA==\n/, "")), refused());
  fails(t, odd(sopsYaml([OWNER]).replace(/ +-----END AGE ENCRYPTED FILE-----\n/, "")), refused());
  // a `recipient:` line pushed into the `enc` block is that block's text, not a recipient.
  fails(t, odd(sopsYaml([OWNER]).replace(/\n( +)recipient: /, "\n$1  recipient: ")), refused());
  // json that spells its ciphertext with escapes is still a sops file.
  fails(t, odd(sopsJson([CLASSICAL]).replaceAll("ENC[", "\\u0045NC["), "notes/jar.txt"), /^notes\/jar\.txt: 1 classical recipient/);
  const json = JSON.parse(sopsJson([OWNER]));
  json.sops.age[0].enc = `${ARMOR[0]}\n`;
  fails(t, odd(JSON.stringify(json), "jar.txt"), refused("jar\\.txt"));
  delete json.sops.age[0].enc;
  fails(t, odd(JSON.stringify(json), "jar.txt"), refused("jar\\.txt"));
});

test("recipients are read from the metadata, never from the file's data", (t) => {
  // a reader's recipient string inside the data must not count as the file being encrypted to it.
  const yaml = ["note_unencrypted:", `    recipient: ${RELAY}`, sopsYaml([OWNER])].join("\n");
  fails(t, { files: { "own/secrets.yaml": yaml }, hosts: { relay: { recipient: "relay", files: ["own/secrets.yaml"] } } }, /^relay: reads own\/secrets\.yaml, which is not encrypted to &relay/);
  const json = JSON.parse(sopsJson([OWNER, LAB]));
  json.recipient = RELAY;
  fails(t, { files: { "cookies.txt": JSON.stringify(json), "own/secrets.yaml": sopsYaml([OWNER]) }, hosts: { relay: { recipient: "relay", files: ["cookies.txt"] } } }, /^relay: reads cookies\.txt, which is not encrypted to &relay/);
});

test("a file that differs from its rule, or has none, fails", (t) => {
  // both directions: a recipient the rule does not list, and one it lists that the file lacks.
  fails(t, { files: { "own/secrets.yaml": sopsYaml([OWNER, RELAY]) } }, /^own\/secrets\.yaml: encrypted to &owner, &relay, but its rule .* says &owner\. run: sops updatekeys/);
  fails(t, { files: { "relay/secrets.yaml": sopsYaml([OWNER]) }, hosts: { mac: { recipient: "owner", files: [] } } }, /^relay\/secrets\.yaml: encrypted to &owner, but its rule .* says &owner, &relay/);
  fails(t, { files: { "machines/new.yaml": sopsYaml([OWNER]) }, hosts: { mac: { recipient: "owner", files: [] } } }, /^machines\/new\.yaml: no creation rule/);
  fails(t, { files: { "own/secrets.yaml": "token: plaintext\n" }, hosts: { mac: { recipient: "owner", files: [] } } }, /^own\/secrets\.yaml: matches a creation rule but is not sops-encrypted/);
});

test("a rule the guard cannot fully read fails instead of being skipped", (t) => {
  const base = { files: { "own/secrets.yaml": sopsYaml([OWNER]) }, hosts: { mac: { recipient: "owner", files: [] } } };
  const withRule = (rule: unknown): Tree => ({ ...base, keys: { owner: OWNER }, config: { keys: [OWNER], creation_rules: [rule] } });
  fails(t, withRule({ path_regex: "secrets", key_groups: [{ age: [OWNER], pgp: ["ABCD"] }] }), /expected one key group holding only age recipients/);
  fails(t, withRule({ path_regex: "secrets", key_groups: [{ age: [OWNER] }, { age: [OWNER] }] }), /expected one key group/);
  fails(t, withRule({ path_regex: "secrets", age: OWNER }), /expected only path_regex and key_groups, found age/);
  fails(t, withRule({ path_regex: "secrets", key_groups: [{ age: [RELAY] }] }), /a recipient is not one of the keys/);
  fails(t, withRule({ path_regex: "(", key_groups: [{ age: [OWNER] }] }), /path_regex does not compile/);
  fails(t, { ...base, config: { keys: [OWNER] } }, /has no creation_rules/);
  // an anchor the line pattern cannot see would be a recipient without a name.
  fails(t, { ...base, configText: "keys:\n  - &owner\n    age1pq1owner\n" }, /every entry must be one line/);
});
