/**
 * builds touch/touch.cpp, the one thing here no qml can do, as the module
 * `Touch` in `dir`, with the qt `runner` itself was built against.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function buildTouch(runner: string, dir: string): void {
  const [base, version] = /\/nix\/store\/[a-z0-9]{32}-qtbase-(\d+\.\d+\.\d+)/.exec(readFileSync(runner, "latin1")) ?? [];
  if (!base) throw new Error(`${runner}: no qtbase from nix in it, so touch.cpp can't be built`);
  const out = join(dir, "Touch");
  mkdirSync(out);
  const source = fileURLToPath(new URL("touch/touch.cpp", import.meta.url));
  const roots = [base, join(dirname(runner), "..")];
  const includes = roots.flatMap((r) => ["", "QtCore", "QtGui", "QtQml", "QtNetwork", "QtQmlIntegration"].map((m) => `-I${r}/include/${m}`));
  // qpa's, which are a version's own.
  for (const headers of ["include/QtGui", "lib/QtGui.framework/Headers"]) includes.push(`-I${base}/${headers}/${version}`);
  execFileSync(join(base, "libexec/moc"), [...includes, source, "-o", join(out, "touch.moc")], { stdio: "inherit" });
  const mac = process.platform === "darwin";
  const link = mac ? ["-dynamiclib", "-undefined", "dynamic_lookup", ...roots.map((r) => `-F${r}/lib`)] : ["-shared"];
  execFileSync("c++", ["-std=c++17", "-fPIC", "-w", ...includes, `-I${out}`, source, ...link, "-o", join(out, mac ? "libtouch.dylib" : "libtouch.so")], { stdio: "inherit" });
  writeFileSync(join(out, "qmldir"), "module Touch\nplugin touch\n");
}
