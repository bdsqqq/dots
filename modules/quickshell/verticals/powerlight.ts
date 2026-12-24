/**
 * the power button's light, a section of the battery detail: follow the
 * screen (default), always on, always off. PowerLight.qml runs
 * `go-power-led get|on|off` and feeds this machine. one command runs at a
 * time; what changed meanwhile is applied once it ends, latest wins.
 *
 * `actual` is only ever what a successful command read back. nothing is
 * retried by itself: the next change, a tap, or opening the detail does.
 */
export const lightPolicies = ["follow", "on", "off"] as const;
export type LightPolicy = (typeof lightPolicies)[number];
export type LightRun = "" | "get" | "on" | "off";
export type LightCtl = {
  /** null until the saved one is read. */
  readonly policy: LightPolicy | null;
  /** niri's monitors are powered; null: niri didn't say. */
  readonly screen: boolean | null;
  /** false: no `go-power-led` here. */
  readonly present: boolean;
  /** "": not known. */
  readonly actual: "" | "on" | "off";
  readonly running: LightRun;
  /** a write asked for while a `get` ran. */
  readonly again: boolean;
  readonly failed: boolean;
  /** the request the next result answers, "" for none. */
  readonly request: string;
};
export type LightEvent =
  | { kind: "loaded"; policy: unknown }
  | { kind: "screen"; on: boolean | null }
  | { kind: "set"; policy: LightPolicy; request: string }
  | { kind: "look" }
  | { kind: "exit"; code: number; out: string };
/** `run`: start this command; `fail`: this request failed. */
export type LightStep = { readonly ctl: LightCtl; readonly run: LightRun; readonly fail: string };

export const lightInit: LightCtl = { policy: null, screen: null, present: true, actual: "", running: "", again: false, failed: false, request: "" };

export const isLightPolicy = (raw: unknown): raw is LightPolicy => typeof raw === "string" && (lightPolicies as readonly string[]).indexOf(raw) >= 0;

/** what the light should be, "" while that isn't known: then it's left alone. */
export function lightWant(c: { readonly policy: LightPolicy | null; readonly screen: boolean | null }): "" | "on" | "off" {
  if (c.policy === null) return "";
  if (c.policy !== "follow") return c.policy;
  return c.screen === null ? "" : c.screen ? "on" : "off";
}

function lightWith(c: LightCtl, change: Partial<LightCtl>): LightCtl {
  return Object.assign({}, c, change);
}

function lightAsk(c: LightCtl, run: LightRun): LightStep {
  if (run === "") return { ctl: c, run: "", fail: "" };
  if (c.running !== "") return { ctl: c.running === "get" && run !== "get" ? lightWith(c, { again: true }) : c, run: "", fail: "" };
  return { ctl: lightWith(c, { running: run, again: false }), run, fail: "" };
}

export function lightStep(c: LightCtl, e: LightEvent): LightStep {
  if (e.kind === "loaded") {
    if (c.policy !== null) return lightAsk(c, "");
    const next = lightWith(c, { policy: isLightPolicy(e.policy) ? e.policy : "follow" });
    return lightAsk(next, lightWant(next) || "get");
  }
  if (e.kind === "screen") {
    const next = lightWith(c, { screen: e.on });
    return lightAsk(next, next.present && lightWant(next) !== lightWant(c) ? lightWant(next) : "");
  }
  if (e.kind === "set") {
    const next = lightWith(c, { policy: e.policy, request: e.request });
    return lightAsk(next, lightWant(next));
  }
  if (e.kind === "look") return lightAsk(c, c.policy === null ? "" : "get");

  const ran = c.running;
  const out = e.out.trim();
  const ok = e.code === 0 && (out === "on" || out === "off") && (ran === "get" || out === ran);
  const next = lightWith(c, { running: "", again: false, present: e.code !== 127, actual: ok ? (out as "on" | "off") : "", failed: !ok });
  const want = lightWant(next);
  // a get that finds another state than wanted (firmware, another program) puts it back, once.
  const write = next.present && want !== "" && (ran === "get" ? c.again || (ok && out !== want) : ran !== want);
  if (write) return lightAsk(next, want);
  return { ctl: lightWith(next, { request: "" }), run: "", fail: !ok && want !== "" ? c.request : "" };
}

export type PowerLight = { policy: LightPolicy; want: "" | "on" | "off"; actual: "" | "on" | "off"; present: boolean; busy: boolean; failed: boolean };

/** null until the saved policy is read. */
export function lightReadback(c: LightCtl): PowerLight | null {
  if (c.policy === null) return null;
  return { policy: c.policy, want: lightWant(c), actual: c.actual, present: c.present, busy: c.running !== "", failed: c.failed };
}

/** the light is as the policy wants it, or the policy has nothing to go by. */
export function lightSettled(l: PowerLight, p: LightPolicy): boolean {
  return l.policy === p && !l.busy && (l.want === "" || l.actual === l.want);
}

/** the line over the choices, "" while all is well. */
export function lightProblem(l: PowerLight): string {
  if (!l.present) return "Not available";
  if (l.busy) return "";
  if (l.failed) return l.want === "" ? "Can't read the light" : `Couldn't turn the light ${l.want}`;
  return l.want === "" ? "Can't tell if the screen is on" : "";
}
