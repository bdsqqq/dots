/**
 * the wake gate's decisions (wake-rules.h), compiled as they are and tried in
 * every combination. what the processes do with them: ../tests/wake-vm.
 *
 *   node --experimental-strip-types --test modules/quickshell/verticals/wake.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "wake-rules-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const main = `
#include "wake-rules.h"
#include <stdio.h>
int main(void) {
  char what;
  int a, b, c, d, e, n;
  char irq[64];
  struct presses p = {0};
  unsigned button;
  while (scanf(" %c", &what) == 1) {
    if (what == 'f' && scanf("%d %d %d %d %d %d %63s", &a, &b, &c, &d, &e, &n, irq) == 7) {
      struct facts f = {.covered = a, .slept = b, .docked = c, .shell_answers = d, .critical = e, .resuspends = n, .irq = irq[0] == '-' ? "" : irq};
      printf("%d %d\\n", may_ask(&f), may_resuspend(&f));
    } else if (what == 'p' && scanf("%u", &button) == 1) {
      bool open = press(&p, button);
      printf("%d %d\\n", open, p.count);
      if (open) p.count = 0;
    }
  }
}`;
writeFileSync(join(dir, "main.c"), main);
execFileSync("cc", ["-std=gnu17", "-Wall", "-Wextra", "-Werror", "-I", here, join(dir, "main.c"), "-o", join(dir, "rules")]);
const ask = (lines: readonly string[]): number[][] =>
  execFileSync(join(dir, "rules"), { input: lines.join("\n") + "\n", encoding: "utf8" }).trim().split("\n").map((l) => l.split(" ").map(Number));

test("one doubt is enough to wake normally, whatever else holds", () => {
  const bits = [0, 1];
  const all: { line: string; ask: boolean; again: boolean }[] = [];
  for (const covered of bits) for (const slept of bits) for (const docked of bits) for (const answers of bits) for (const critical of bits)
    for (const resuspends of [0, 1, 2, 3, 9]) for (const irq of ["i8042", "-", "acpi", "pinctrl_amd", "xhci_hcd", "i8042x", "GXTP6933:00"]) {
      const may = covered && slept && !docked && answers && !critical && irq === "i8042";
      all.push({ line: `f ${covered} ${slept} ${docked} ${answers} ${critical} ${resuspends} ${irq}`, ask: Boolean(may), again: Boolean(may) && resuspends < 2 });
    }
  const got = ask(all.map((c) => c.line));
  assert.equal(got.length, all.length);
  all.forEach((c, i) => assert.deepEqual(got[i], [Number(c.ask), Number(c.again)], c.line));
});

test("random presses: open on the third of one button in a row, never sooner or later", () => {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const buttons = Array.from({ length: 20000 }, () => [115, 114, 28, 4294967295][Math.floor(next() * next() * 4)]!);
  const got = ask(buttons.map((b) => `p ${b}`));
  let run = 0;
  buttons.forEach((b, i) => {
    run = run > 0 && b === buttons[i - 1] ? run + 1 : 1;
    assert.deepEqual(got[i], [Number(run === 3), run], `press ${i}`);
    if (run === 3) run = 0;
  });
});

test("no input device is ever grabbed, and the end is SIGKILL from the kernel, set first", () => {
  const code = (file: string) => readFileSync(join(here, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const both = code("wake-gate.c") + code("wake-screen.c");
  assert.doesNotMatch(both, /EVIOCGRAB/);
  // only two times are ever set: at the start, and at the touch that lights the dark.
  assert.equal(both.match(/end_within\(\w+_LIFE\)/g)?.length, 2);
  assert.equal(both.match(/timer_settime/g)?.length, 1);
  const main = both.slice(both.indexOf("int gate_main(bool is_dark)"));
  assert.ok(main.indexOf("end_within") < main.indexOf("wl_display_connect"));
});
