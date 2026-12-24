import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// https://download.lenovo.com/consumer/mobiles/rrcn12ww.exe → WinRRCN12WW.fd
// Stock DSDT: LTM1 through WMAF [0x3f13,0x416a), ERAM through LPBL
// [0xb628,0xb6a2). Firmware patches other parts of the table at boot.
export function verifyDsdt(table: Buffer) {
  function matches(marker: string, size: number, digest: string) {
    const tag = Buffer.from(marker, "latin1");
    const offset = table.indexOf(tag);
    return offset >= 36 && table.lastIndexOf(tag) === offset &&
      createHash("sha256").update(table.subarray(offset, offset + size)).digest("hex") === digest;
  }
  if (table.length < 36 || table.toString("latin1", 0, 4) !== "DSDT" ||
      table.readUInt32LE(4) !== table.length || table.reduce((sum, byte) => sum + byte, 0) % 256 !== 0 ||
      !matches("\x08LTM1", 599, "d088b7111ec2f84c1a08fbae6b2bb1f748e506b23904b51c0b72503d095859fe") ||
      !matches("\x5b\x80ERAM", 122, "769eb82e80eada0ec703c06070684cac4966d1338a519f105171d980473f57d0")) {
    throw new Error("unverified power LED firmware layout");
  }
}

// WMAF lighting ID 3: GLT1 returns [enabled, 0]; SLT2 sets just the inverted
// LPBL bit (ERAM + 0x10, bit 6) via ByteAcc, Lock, Preserve. No raw EC access.

const acpi = "/proc/acpi/call";
const get = String.raw`\_SB.GZFD.WMAF 0 0x01 0x03`;
const set = {
  on: String.raw`\_SB.GZFD.WMAF 0 0x02 {0x03, 0x01, 0x00}`,
  off: String.raw`\_SB.GZFD.WMAF 0 0x02 {0x03, 0x00, 0x00}`,
};

function readState(response: string) {
  if (response === "{0x00, 0x00}\0") return "off";
  if (response === "{0x01, 0x00}\0") return "on";
  throw new Error("unrecognized power LED response");
}

export function powerLed(args: string[], model: string, bios: string, call: (method: string) => string) {
  const [verb] = args;
  if (args.length !== 1 || (verb !== "get" && verb !== "on" && verb !== "off")) {
    throw new Error("usage: go-power-led get|on|off");
  }
  if (model !== "83N0" || bios !== "RRCN12WW") throw new Error("unsupported firmware");

  const before = readState(call(get));
  if (verb === "get" || verb === before) return before;
  if (call(set[verb]) !== "0x0\0") throw new Error("power LED request failed");
  const after = readState(call(get));
  if (after !== verb) throw new Error("power LED change not confirmed");
  return after;
}

if (import.meta.main) {
  try {
    const model = readFileSync("/sys/class/dmi/id/product_name", "utf8").trim();
    const bios = readFileSync("/sys/class/dmi/id/bios_version", "utf8").trim();
    verifyDsdt(readFileSync("/sys/firmware/acpi/tables/DSDT"));
    const state = powerLed(process.argv.slice(2), model, bios, (method) => {
      writeFileSync(acpi, method);
      return readFileSync(acpi, "utf8");
    });
    console.log(state);
  } catch (error) {
    console.error("go-power-led:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
