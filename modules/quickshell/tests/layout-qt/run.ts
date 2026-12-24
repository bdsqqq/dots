/**
 * runs tst_layout.qml: the microphone and Night Shift where they live now, in
 * the sound and display cards (controls/Guests.qml), pressed, on their real
 * definitions; and the mark on the sound tile. stand-ins and arguments: ../awake-qt/run.ts.
 */
import { fileURLToPath } from "node:url";

process.env["QMLTESTSUITE"] = fileURLToPath(new URL("tst_layout.qml", import.meta.url));
await import("../awake-qt/run.ts");
