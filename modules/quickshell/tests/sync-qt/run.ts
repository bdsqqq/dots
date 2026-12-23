/**
 * runs tst_sync.qml: the real detail card on the real tailscale and syncthing
 * definitions, pressed, and their real providers with the test as curl. stand-ins and arguments: ../awake-qt/run.ts.
 */
import { fileURLToPath } from "node:url";

process.env["QMLTESTSUITE"] = fileURLToPath(new URL("tst_sync.qml", import.meta.url));
await import("../awake-qt/run.ts");
