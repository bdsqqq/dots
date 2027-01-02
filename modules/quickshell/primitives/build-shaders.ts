/**
 * compiles shaders/*.frag into the committed shaders/*.frag.qsb that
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
 * it also bundles scrolledge.ts, the edge shader's reference math, into
 * ScrollEdgeLogic.js for ScrollEdge.qml, the way build.ts makes FrameLogic.js.
 *
 * niri draws the same glass from its own copies of `shared`, in
 * ../../niri/niri-shell-glass.patch: change those with them.
 *
 * --check exits 1 if a committed .qsb or ScrollEdgeLogic.js is stale, or a
 * copy differs.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../launcher/build.ts";

const shaders = new URL("shaders/", import.meta.url);
const flake = fileURLToPath(new URL("../../../", import.meta.url));
export const sources = ["liquidglass.frag", "knoblens.frag", "scrolledge.frag", "edgeblur.frag", "edgeveil.frag", "googlass.frag", "goomask.frag", "underbar.frag", "loginglass.frag"] as const;
/** what niri has copies of, as they are. */
export const shared = ["glass-shape.glsl", "glass-shade.glsl", "dither.glsl"] as const;
const niriPatch = new URL("../../niri/niri-shell-glass.patch", import.meta.url);

/** a file that a patch adds, or null. */
export function addedFile(patch: string, path: string): string | null {
  const lines = patch.split("\n");
  const start = lines.indexOf(`+++ b/${path}`);
  const size = /^@@ -0,0 \+1(?:,(\d+))? @@/.exec(lines[start + 1] ?? "");
  if (start < 0 || !size) return null;
  return lines.slice(start + 2, start + 2 + Number(size[1] ?? 1)).map((line) => `${line.slice(1)}\n`).join("");
}

/** the shared sources that niri's copy differs from. */
export function differing(patch: string = readFileSync(niriPatch, "utf8")): string[] {
  return shared.filter((name) => addedFile(patch, `src/render_helpers/shaders/${name}`) !== readFileSync(new URL(name, shaders), "utf8"));
}

const logic = new URL("ScrollEdgeLogic.js", import.meta.url);

export function renderEdgeLogic(): string {
  return render((name) => readFileSync(new URL(name, import.meta.url), "utf8"), ["scrolledge.ts"]);
}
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
  const edge = renderEdgeLogic();
  if (!check) writeFileSync(logic, edge);
  else if (readFileSync(logic, "utf8") !== edge) {
    console.error("ScrollEdgeLogic.js is stale: run build-shaders.ts");
    process.exitCode = 1;
  }
  for (const name of check ? differing() : []) {
    console.error(`${name} differs in niri-shell-glass.patch: niri would draw other glass`);
    process.exitCode = 1;
  }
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
