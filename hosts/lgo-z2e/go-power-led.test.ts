import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { powerLed, verifyDsdt } from "./go-power-led.ts";

const get = "\\_SB.GZFD.WMAF 0 0x01 0x03";
const on = "\\_SB.GZFD.WMAF 0 0x02 {0x03, 0x01, 0x00}";
const off = "\\_SB.GZFD.WMAF 0 0x02 {0x03, 0x00, 0x00}";
const zero = "{0x00, 0x00}\0";
const one = "{0x01, 0x00}\0";
const accepted = "0x0\0";

test("reject malformed or unrelated ACPI tables", () => {
  assert.throws(() => verifyDsdt(Buffer.alloc(0)), /layout/);
  const table = Buffer.alloc(36);
  table.write("DSDT");
  table.writeUInt32LE(table.length, 4);
  table[9] = -table.reduce((sum, byte) => sum + byte, 0);
  assert.throws(() => verifyDsdt(table), /layout/);
});

// Use Lenovo's extracted DSDT, not a copy of firmware in the repository.
const fixturePath = process.env.RRCN12WW_DSDT;
test("verified firmware rejects changes to either region even with a valid checksum", { skip: !fixturePath }, () => {
  const table = readFileSync(fixturePath!);
  verifyDsdt(table);
  for (const marker of ["WMAF", "\x5b\x80ERAM"]) {
    const changed = Buffer.from(table);
    const index = changed.indexOf(marker, 0, "latin1") + 8;
    changed[index]++;
    changed[9]--;
    assert.throws(() => verifyDsdt(changed), /layout/);
  }
});

function fixture(...responses: string[]) {
  const calls: string[] = [];
  function run(verb: string) {
    return powerLed([verb], "83N0", "RRCN12WW", (method) => {
      calls.push(method);
      const response = responses.shift();
      if (response === undefined) throw new Error("I/O error");
      return response;
    });
  }
  return { calls, run };
}

test("reject invalid requests and unverified firmware before any ACPI access", () => {
  const calls: string[] = [];
  const call = (method: string) => { calls.push(method); return zero; };
  for (const args of [[], ["get", "on"], ["toggle"], ["on\n"], ["constructor"], [off]]) {
    assert.throws(() => powerLed(args, "83N0", "RRCN12WW", call), /usage/);
  }
  assert.throws(() => powerLed(["on"], "83N1", "RRCN12WW", call), /firmware/);
  assert.throws(() => powerLed(["on"], "83N0", "RRCN16WW", call), /firmware/);
  assert.deepEqual(calls, []);
});

test("get and idempotent sets never write", () => {
  const f = fixture(one, zero, one, zero);
  assert.equal(f.run("get"), "on");
  assert.equal(f.run("get"), "off");
  assert.equal(f.run("on"), "on");
  assert.equal(f.run("off"), "off");
  assert.deepEqual(f.calls, [get, get, get, get]);
});

test("both transitions require a fresh read after the exact LED command", () => {
  const f = fixture(one, accepted, zero, zero, accepted, one);
  assert.equal(f.run("off"), "off");
  assert.equal(f.run("on"), "on");
  assert.deepEqual(f.calls, [get, off, get, get, on, get]);
});

test("unknown state never leads to a write", () => {
  for (const response of ["", "not called\0", "Error: AE_ERROR\0", "0x2\0", "0x0\0junk", "0x1\0", accepted, "{0x01}\0", "{0x01, 0x01}\0", "{0x01, 0x00}"]) {
    const f = fixture(response);
    assert.throws(() => f.run("off"), /unrecognized/);
    assert.deepEqual(f.calls, [get]);
  }
});

test("never claim success or retry blindly on rejection or missing/mismatched confirmation", () => {
  for (const responses of [[one], [one, "Error: AE_ERROR\0"], [one, zero], [one, accepted], [one, accepted, one], [one, accepted, ""]]) {
    const f = fixture(...responses);
    assert.throws(() => f.run("off"));
    assert.deepEqual(f.calls, responses[1] !== accepted ? [get, off] : [get, off, get]);
  }
});
