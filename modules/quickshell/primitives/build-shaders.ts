/**
 * compiles shaders/*.frag and *.vert into the committed shaders/*.qsb that
 * ShaderEffect loads.
 *
 * Qt 6's ShaderEffect only takes precompiled .qsb packs, and the shell runs
 * straight from the working tree (~/.config/quickshell links here), with no
 * nix build step to compile them. so the .qsb is generated and committed,
 * like FrameLogic.js: edit the .frag, rerun this, never hand-edit the .qsb.
 *
 * targets: SPIR-V (vulkan, always emitted by qsb) and GLSL 330 / 300 es
 * (opengl, desktop and gles); the shell only runs on linux, so no HLSL/MSL.
 * qsb comes from PATH, else from nixpkgs#qt6.qtshadertools pinned by the flake.
 * its output is byte-for-byte deterministic for a given qsb version.
 *
 *   node --experimental-strip-types modules/quickshell/primitives/build-shaders.ts [--check]
 *
 * --check exits 1 if a committed .qsb is stale.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const shaders = new URL("shaders/", import.meta.url);
const flake = fileURLToPath(new URL("../../../", import.meta.url));
export const sources = ["liquidglass.frag", "keyline.vert", "keyline.frag"] as const;
const qsbArgs = ["--glsl", "300 es,330"];

function hasQsb(): boolean {
  try {
    execFileSync("qsb", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function compile(name: string): Buffer {
  const out = join(mkdtempSync(join(tmpdir(), "qsb-")), `${name}.qsb`);
  const input = fileURLToPath(new URL(name, shaders));
  const args = [...qsbArgs, "-o", out, input];
  if (hasQsb()) execFileSync("qsb", args, { stdio: "inherit" });
  else execFileSync("nix", ["shell", "--inputs-from", flake, "nixpkgs#qt6.qtshadertools", "-c", "qsb", ...args], { stdio: "inherit" });
  return readFileSync(out);
}

function main(): void {
  const check = process.argv.includes("--check");
  for (const name of sources) {
    const target = new URL(`${name}.qsb`, shaders);
    const expected = compile(name);
    if (!check) {
      writeFileSync(target, expected);
      continue;
    }
    if (!readFileSync(target).equals(expected)) {
      console.error(`${name}.qsb is stale: run build-shaders.ts`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
