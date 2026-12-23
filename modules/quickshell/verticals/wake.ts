/**
 * the wake gate: after an accidental wake the screen stays black until one
 * button is pressed three times; five seconds without that and it sleeps
 * again. overlays/WakeGate.qml runs the effects, quickshell-wake
 * (wake-gate.c) reads the buttons and names what woke the device.
 *
 * the rule behind every branch: whatever is unknown, late or broken wakes the
 * device normally. a gate that is wrong costs a stray wake, never a lockout.
 */

/** what woke it. `other`: a charger, a bluetooth controller, or not known. */
export type WakeCause = "power" | "key" | "touch" | "other";

/**
 * awake: nothing covered, nothing grabbed.
 * sleeping: covered in black, on the way into or out of a suspend.
 * gated: resumed, asking for the presses.
 * dark: running with every screen off; a touch asks instead of lighting up.
 * darkGated: a touch lit the dark screens, asking for the taps.
 */
export type WakeMode = "awake" | "sleeping" | "gated" | "dark" | "darkGated";

export type WakeCtl = {
  readonly mode: WakeMode;
  /** the helper holds its lock and listens. */
  readonly ready: boolean;
  /** taps count: only when a touch is what woke it. */
  readonly touch: boolean;
  /** a key code, "touch", or "" before the first press. */
  readonly button: string;
  readonly count: number;
  /** gates in a row that ran out and went back to sleep. */
  readonly timeouts: number;
  /** helper starts in a row that never got ready. */
  readonly failures: number;
};

/** what makes a gate wrong to show, read when it matters. */
export type WakeContext = {
  readonly external: boolean;
  readonly critical: boolean;
};

export type WakeEvent =
  | { readonly kind: "line"; readonly line: string }
  /** the black surface has been on screen for a frame. */
  | { readonly kind: "shown" }
  | { readonly kind: "timer" }
  | { readonly kind: "suspendFailed" }
  | { readonly kind: "helperExited" }
  /** every screen off, asked for in the shell. */
  | { readonly kind: "dark" }
  | { readonly kind: "context" };

export type WakeEffect =
  | { readonly kind: "send"; readonly text: string }
  /** one timer: each replaces the last. */
  | { readonly kind: "timer"; readonly ms: number }
  | { readonly kind: "cancel" }
  | { readonly kind: "suspend" }
  | { readonly kind: "monitors"; readonly on: boolean }
  | { readonly kind: "restart"; readonly ms: number };

export type WakeStep = { readonly ctl: WakeCtl; readonly effects: readonly WakeEffect[] };

export const wakePresses = 3;
export const wakeGateMs = 5000;
/** the third gate in a row that runs out wakes the device: at most two more suspends. */
export const wakeMaxTimeouts = 3;
/** awake time spent covered without news. the clock stands still in a suspend. */
export const wakeSleepMs = 20000;
const wakeMaxFailures = 5;

export function wakeInit(): WakeCtl {
  return { mode: "awake", ready: false, touch: false, button: "", count: 0, timeouts: 0, failures: 0 };
}

export function wakeCovered(ctl: WakeCtl): boolean {
  return ctl.mode !== "awake" && ctl.mode !== "dark";
}

export function wakeAsking(ctl: WakeCtl): boolean {
  return ctl.mode === "gated" || ctl.mode === "darkGated";
}

function wakeWith(ctl: WakeCtl, change: Partial<WakeCtl>): WakeCtl {
  return Object.assign({}, ctl, change);
}

function wakeNormally(ctl: WakeCtl): WakeStep {
  if (ctl.mode === "awake") return { ctl, effects: [] };
  return {
    ctl: wakeWith(ctl, { mode: "awake", touch: false, button: "", count: 0, timeouts: 0 }),
    effects: [{ kind: "cancel" }, { kind: "send", text: "release" }],
  };
}

function wakeAsk(ctl: WakeCtl, mode: "gated" | "darkGated", touch: boolean): WakeCtl {
  return wakeWith(ctl, { mode, touch, button: "", count: 0 });
}

function wakePress(ctl: WakeCtl, button: string): WakeStep {
  if (!wakeAsking(ctl) || (button === "touch" && !ctl.touch)) return { ctl, effects: [] };
  const next = wakeWith(ctl, { button, count: button === ctl.button ? ctl.count + 1 : 1 });
  return next.count >= wakePresses ? wakeNormally(next) : { ctl: next, effects: [] };
}

function wakeLine(ctl: WakeCtl, line: string, context: WakeContext): WakeStep {
  const words = line.split(" ");
  switch (words[0]) {
    case "ready":
      return { ctl: wakeWith(ctl, { ready: true, failures: 0 }), effects: [] };
    case "sleep":
      return { ctl: wakeWith(ctl, { mode: "sleeping", touch: false, button: "", count: 0 }), effects: [{ kind: "timer", ms: wakeSleepMs }] };
    // `woke <cause> <1 on external power>`
    case "woke": {
      if (ctl.mode !== "sleeping") return { ctl, effects: [{ kind: "send", text: "release" }] };
      const gate = words[1] === "key" || words[1] === "touch";
      const docked = words[2] !== "0" && context.external;
      if (!gate || docked || context.critical) return wakeNormally(ctl);
      return { ctl: wakeAsk(ctl, "gated", words[1] === "touch"), effects: [{ kind: "timer", ms: wakeGateMs }] };
    }
    case "power":
      // dark: niri hears this one too, and suspends.
      return ctl.mode === "dark" ? { ctl, effects: [] } : wakeNormally(ctl);
    case "press":
      return words[1] ? wakePress(ctl, words[1]) : { ctl, effects: [] };
    // a finger came and went on the dark panel.
    case "touched":
      if (ctl.mode !== "dark") return { ctl, effects: [] };
      return { ctl: wakeAsk(ctl, "darkGated", true), effects: [{ kind: "timer", ms: wakeGateMs }] };
    // a key or a mouse: niri has lit the screens itself.
    case "lit":
      return ctl.mode === "dark" || ctl.mode === "darkGated" ? wakeNormally(ctl) : { ctl, effects: [] };
  }
  return { ctl, effects: [] };
}

function wakeTimeout(ctl: WakeCtl): WakeStep {
  if (ctl.mode === "darkGated")
    return {
      ctl: wakeWith(ctl, { mode: "dark", touch: false, button: "", count: 0 }),
      effects: [{ kind: "monitors", on: false }, { kind: "send", text: "dark" }],
    };
  if (ctl.mode !== "gated" || ctl.timeouts + 1 >= wakeMaxTimeouts) return ctl.mode === "dark" ? { ctl, effects: [] } : wakeNormally(ctl);
  // covered until logind says `sleep`; the timer wakes it if that never comes.
  return {
    ctl: wakeWith(ctl, { mode: "sleeping", touch: false, button: "", count: 0, timeouts: ctl.timeouts + 1 }),
    effects: [{ kind: "timer", ms: wakeSleepMs }, { kind: "suspend" }],
  };
}

export function wakeStep(ctl: WakeCtl, event: WakeEvent, context: WakeContext): WakeStep {
  switch (event.kind) {
    case "line":
      return wakeLine(ctl, event.line, context);
    case "shown":
      if (ctl.mode === "sleeping") return { ctl, effects: [{ kind: "send", text: "covered" }] };
      // lit only under the black, so the desktop never shows.
      return { ctl, effects: ctl.mode === "darkGated" ? [{ kind: "monitors", on: true }] : [] };
    case "timer":
      return wakeTimeout(ctl);
    case "suspendFailed":
      return ctl.mode === "sleeping" ? wakeNormally(ctl) : { ctl, effects: [] };
    case "helperExited": {
      const woken = wakeNormally(ctl);
      const failures = ctl.failures + 1;
      // nobody left to hear a `send`.
      const effects: WakeEffect[] = woken.effects.filter((e) => e.kind !== "send");
      // its touch grab died with it, so a dark screen lights on touch again.
      if (ctl.mode === "darkGated") effects.push({ kind: "monitors", on: true });
      if (failures < wakeMaxFailures) effects.push({ kind: "restart", ms: 1000 * 2 ** failures });
      return { ctl: wakeWith(woken.ctl, { ready: false, failures }), effects };
    }
    case "dark": {
      if (ctl.mode !== "awake") return { ctl, effects: [] };
      const off: WakeEffect = { kind: "monitors", on: false };
      if (!ctl.ready) return { ctl, effects: [off] };
      return { ctl: wakeWith(ctl, { mode: "dark" }), effects: [{ kind: "send", text: "dark" }, off] };
    }
    case "context":
      return context.critical && wakeAsking(ctl) ? wakeNormally(ctl) : { ctl, effects: [] };
  }
}

/** the one line of text. */
export function wakePrompt(ctl: WakeCtl): string {
  if (!wakeAsking(ctl)) return "";
  if (ctl.count === 0) return ctl.touch ? "Tap here three times" : "Press any button three times";
  const left = wakePresses - ctl.count === 1 ? "one more time" : "two more times";
  if (ctl.button === "touch") return `Tap ${left}`;
  const name = ctl.button === "115" ? "volume up" : ctl.button === "114" ? "volume down" : "the same button";
  return `Press ${name} ${left}`;
}
