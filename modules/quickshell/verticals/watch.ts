/**
 * the machine behind a control whose truth lives in a daemon on this device
 * (tailscale.ts, syncthing.ts). the daemon has an event stream, a way to read
 * its whole state and a way to change it; the provider does those three and
 * reports back, `watchStep` decides when.
 *
 * the stream never says what the state is, only that it's time to read it, so
 * a missed or misread event can't leave a wrong state behind. it runs while a
 * view holds the vertical or a request waits. a request looks before it writes,
 * and only a read begun after the write can confirm it.
 */
export type WatchRules<S> = {
  /** one read's text; null: not something this daemon says. */
  parse(text: string): S | null;
  /** what a request does to a daemon in this state: a body to send, "" if it's so already, or why not. */
  plan(op: string, value: unknown, snap: S): { body: string } | { fail: WatchFail };
  /** the stream's lines are never further apart than this, unless it hangs. */
  silenceMs: number;
};
export type WatchDown = "gone" | "silent" | "refused" | "odd";
export type WatchFail = "denied" | "credentials" | "disappeared" | "driver";
export type WatchJob = {
  request: string;
  op: string;
  value: unknown;
  /** look at the state first, change it, then look again. */
  step: "look" | "write" | "confirm";
  /** the first read begun late enough to count. */
  from: number;
};
export type WatchState<S> = {
  held: boolean;
  /** `snap` or `down` was read while we listened: it's true now. */
  live: boolean;
  snap: S | null;
  /** "gone": nobody there. "silent": it doesn't answer. "refused": it doesn't take our key. "odd": it answers something else. */
  down: "" | WatchDown;
  at: number;
  /** the stream that should run, 0 for none; every start gets a number. */
  stream: number;
  streams: number;
  /** when its last line came, by the wall clock. */
  heard: number;
  tries: number;
  wait: "" | "silence" | "retry";
  /** the read that's out, 0 for none; `again`: another right after it. */
  ask: number;
  asks: number;
  again: boolean;
  job: WatchJob | null;
  /** the request whose change is out, or was. */
  sent: string;
  /** the request whose outcome the last read shows. */
  done: string;
};
export type WatchEvent =
  | { kind: "hold"; on: boolean }
  /** someone reads without holding. */
  | { kind: "peek" }
  | { kind: "request"; request: string; op: string; value: unknown }
  /** it no longer waits: applied, failed or out of time. */
  | { kind: "settled"; request: string }
  | { kind: "line"; stream: number; news: boolean; at: number }
  | { kind: "ended"; stream: number }
  | { kind: "reply"; ask: number; down: "" | WatchDown; text: string; at: number }
  /** `status`: http's, 0 without one. */
  | { kind: "wrote"; request: string; status: number }
  | { kind: "timer" };
export type WatchDo<S> = {
  state: WatchState<S>;
  /** start this read; 0 for none. */
  read: number;
  /** send this change. */
  write: { request: string; body: string } | null;
  failed: { request: string; reason: WatchFail } | null;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
};

export const watchInit: WatchState<never> = {
  held: false, live: false, snap: null, down: "", at: 0, stream: 0, streams: 0, heard: 0, tries: 0,
  wait: "", ask: 0, asks: 0, again: false, job: null, sent: "", done: "",
};

/** a stream that dropped is tried again after 1, 2, 4, then every 5 s, while someone looks. */
export const watchRetryMs = (tries: number): number => Math.min(5000, 1000 * Math.pow(2, tries));
/** our clock jumped this far between two lines: we slept. */
const watchSleptMs = 10000;

export function watchStep<S>(rules: WatchRules<S>, before: WatchState<S>, e: WatchEvent): WatchDo<S> {
  // a heartbeat changes nothing but the clock.
  const s: WatchState<S> = Object.assign({}, before);
  const out: WatchDo<S> = { state: s, read: 0, write: null, failed: null, timer: -1 };
  const wait = (what: WatchState<S>["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  /** a read begun from now on; its number. */
  const read = (): number => {
    if (s.ask !== 0) { s.again = true; return s.asks + 1; }
    s.ask = s.asks = s.asks + 1;
    return (out.read = s.ask);
  };
  const listen = (): void => {
    s.stream = s.streams = s.streams + 1;
    s.heard = 0;
    wait("silence", rules.silenceMs);
  };
  const retry = (): void => {
    s.stream = 0;
    wait("retry", watchRetryMs(s.tries));
    s.tries += 1;
  };
  const wanted = (): boolean => s.held || s.job !== null;
  const start = (): void => {
    if (s.stream !== 0 || s.wait === "retry") return;
    s.live = false; s.tries = 0;
    listen();
  };
  const rest = (): void => {
    if (wanted()) return;
    s.stream = 0; s.live = false; s.again = false;
    wait("", 0);
  };
  const fail = (reason: WatchFail): void => {
    if (s.job) out.failed = { request: s.job.request, reason };
    s.job = null;
    rest();
  };

  if (e.kind === "hold") {
    if (e.on === s.held) return out;
    s.held = e.on;
    if (e.on) { start(); read(); }
    else rest();
  } else if (e.kind === "peek") {
    if (!s.live && s.ask === 0) read();
  } else if (e.kind === "request") {
    start();
    s.job = { request: e.request, op: e.op, value: e.value, step: "look", from: read() };
  } else if (e.kind === "settled") {
    if (s.job && s.job.request === e.request) { s.job = null; rest(); }
  } else if (e.kind === "line") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    // the second line on: one that greets and hangs up still counts as a failed try.
    if (s.heard !== 0) s.tries = 0;
    if (e.news || (s.heard !== 0 && e.at - s.heard > watchSleptMs)) read();
    s.heard = e.at;
    wait("silence", rules.silenceMs);
  } else if (e.kind === "ended") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    retry();
    read();
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "retry" && wanted()) { listen(); read(); }
    // silent: a read tells hanging from having nothing to say. not armed again
    // until the next line, or a daemon that says nothing would be polled.
    else if (was === "silence") read();
  } else if (e.kind === "wrote") {
    if (!s.job || s.job.request !== e.request || s.job.step !== "write") return out;
    if (e.status === 200) s.job = Object.assign({}, s.job, { step: "confirm", from: read() });
    else { read(); fail(e.status === 403 ? "denied" : "driver"); }
  } else if (e.kind === "reply") {
    if (e.ask !== s.ask || s.ask === 0) return out;
    s.ask = 0;
    const snap = e.down === "" ? rules.parse(e.text) : null;
    s.snap = snap;
    s.down = snap ? "" : e.down || "odd";
    s.at = e.at;
    s.live = wanted();
    if (!snap && s.stream !== 0) retry();
    if (s.job && e.ask >= s.job.from) {
      if (s.job.step === "look") {
        const plan = snap ? rules.plan(s.job.op, s.job.value, snap) : ({ fail: "driver" } as const);
        if ("fail" in plan) fail(plan.fail);
        else if (plan.body === "") { s.done = s.job.request; s.job = Object.assign({}, s.job, { step: "confirm" }); }
        else { s.job = Object.assign({}, s.job, { step: "write" }); s.sent = s.job.request; out.write = { request: s.job.request, body: plan.body }; }
      } else if (s.job.step === "confirm") s.done = s.job.request;
    }
    if (s.again) { s.again = false; read(); }
  }
  return out;
}
