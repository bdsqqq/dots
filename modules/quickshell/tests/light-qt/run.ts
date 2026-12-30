import { fileURLToPath } from "node:url";

process.env["QMLTESTSUITE"] = fileURLToPath(new URL("tst_light.qml", import.meta.url));
await import("../awake-qt/run.ts");
