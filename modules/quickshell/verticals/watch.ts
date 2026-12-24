/**
 * the machine behind a control whose truth lives in a daemon on this device
 * (tailscale.ts, syncthing.ts). the daemon has an event stream, a way to read
 * its whole state and a way to change it; the provider does those three and
 * reports back, `watchStep` decides when.
 *
 * the stream never says what the state is, only that it's time to read it, so
 * a missed or misread event can't leave a wrong state behind. it runs while a
 * view holds the vertical or a request waits; one that goes quiet or talks
 * nonsense is replaced. a request looks before it writes, and only a good read
 * begun after the write, showing what was asked, confirms it: also when the
 * write's answer was lost, as it may have happened. a read that nobody waits
 * for any more is dropped.
 *
 * a tile at rest is no reason to hurry (`watchCalm`): it reads once, then waits
 * for the stream's word, which need give no other sign of life, and tries again
 * slowly. an open card or a request gets a stream of its own that proves itself
 * every few seconds.
 */
export type WatchRules<S> = {
  /** one read's text; null: not something this daemon says. */
  parse(text: string): S | null;
  /** what a request does to a daemon in this state: a body to send, "" if it's so already, or why not. */
  plan(op: string, value: unknown, snap: S): { body: string } | { fail: WatchFail };
  /** whether that is so now, or why it never will be. */
  shows(op: string, value: unknown, snap: S): boolean | { fail: WatchFail };
  /** whether a read can show that this was done; else only the daemon's answer says so. */
  traced(op: string): boolean;
  /** the stream's lines are never further apart than this, unless it hangs. */
  silenceMs: number;
  /** the same, of a stream started while `watchCalm`. */
  calmMs: number;
};
export type WatchDown = "gone" | "silent" | "refused" | "odd";
export type WatchFail = "denied" | "credentials" | "disappeared" | "driver";
export type WatchJob = {
  request: string;
  op: string;
  value: unknown;
  /**
   * look at the state first, change it, then look again: "confirm" after a yes;
   * "unsure" without an answer, which takes what comes; "refused" after a no,
   * where one good read decides.
   */
  step: "look" | "write" | "confirm" | "unsure" | "refused";
  /** the first read begun late enough to count. */
  from: number;
};
export type WatchState<S> = {
  held: boolean;
  /** held by more than a tile at rest. */
  eager: boolean;
  /** `snap` or `down` was read while we listened: it's true now. */
  live: boolean;
  snap: S | null;
  /** "gone": nobody there. "silent": it doesn't answer. "refused": it doesn't take our key. "odd": it answers something else. */
  down: "" | WatchDown;
  at: number;
  /** the stream that should run, 0 for none; every start gets a number. */
  stream: number;
  streams: number;
  /** the first read of this time of listening: one begun before it is no proof of now. */
  since: number;
  /** when its last line came, by the wall clock. */
  heard: number;
  tries: number;
  wait: "" | "silence" | "retry";
  /** the read that should be out, 0 for none: any other is ended. `again`: another right after it. */
  ask: number;
  asks: number;
  again: boolean;
  /** the last read that someone asked for by itself (`peek`): letting go doesn't drop it. */
  peeked: number;
  job: WatchJob | null;
  /** the last request there was, however it went. */
  asked: { op: string; value: unknown } | null;
  /** the request whose change should be out, "" for none: one still running for another is ended. */
  write: string;
  /** the request that a read has shown to be done. */
  done: string;
};
export type WatchEvent =
  /** `calm`: for tiles at rest only. */
  | { kind: "hold"; on: boolean; calm?: boolean }
  /** someone reads without holding. */
  | { kind: "peek" }
  | { kind: "request"; request: string; op: string; value: unknown }
  /** it no longer waits: applied, failed or out of time. */
  | { kind: "settled"; request: string }
  /** `news` null: not something this daemon says. */
  | { kind: "line"; stream: number; news: boolean | null; at: number }
  | { kind: "ended"; stream: number }
  | { kind: "reply"; ask: number; down: "" | WatchDown; text: string; at: number }
  /** `status`: http's, 0: no answer, so who knows, -1: it never got there. */
  | { kind: "wrote"; request: string; status: number }
  | { kind: "timer" };
export type WatchDo<S> = {
  state: WatchState<S>;
  /** send this change. */
  write: { request: string; body: string } | null;
  failed: { request: string; reason: WatchFail } | null;
  /** ms to (re)start the one timer with, 0 to stop it, -1 to leave it. */
  timer: number;
};

export const watchInit: WatchState<never> = {
  held: false, eager: false, live: false, snap: null, down: "", at: 0, stream: 0, streams: 0, since: 0, heard: 0, tries: 0,
  wait: "", ask: 0, asks: 0, again: false, peeked: 0, job: null, asked: null, write: "", done: "",
};

/** a stream that dropped or went bad is tried again after 1, 2, 4, then every 5 s, while someone looks. */
export const watchRetryMs = (tries: number): number => Math.min(5000, 1000 * Math.pow(2, tries));
/** and for a tile at rest after 15, 30, then every 60 s. */
export const watchCalmRetryMs = (tries: number): number => Math.min(60000, 15000 * Math.pow(2, tries));
export const watchCalm = <S>(s: WatchState<S>): boolean => !s.eager && s.job === null;
/** hold keys that are tiles' only (Registry.qml hold); the launcher's lists choices. */
export const watchTiles = (keys: readonly string[]): boolean => keys.every((k) => k.indexOf("card:") === 0 && k.indexOf("card:launcher-") !== 0);
/** the last request's op if it is so now, whatever became of the request: a failure said earlier is over. */
export function watchSo<S>(rules: WatchRules<S>, s: WatchState<S>): string {
  return s.live && s.snap && s.asked && rules.traced(s.asked.op) && rules.shows(s.asked.op, s.asked.value, s.snap) === true ? s.asked.op : "";
}
/** our clock jumped this far between two lines: we slept. */
const watchSleptMs = 10000;

export function watchStep<S>(rules: WatchRules<S>, before: WatchState<S>, e: WatchEvent): WatchDo<S> {
  const out = watchNext(rules, before, e);
  const s = out.state;
  const calm = watchCalm(s);
  if (calm === watchCalm(before) || !(before.held || before.job) || !(s.held || s.job)) return out;
  // a slow retry isn't waited for by one in a hurry; a quick one is soon over.
  if (s.stream === 0 && calm) return out;
  // the other kind of stream. what was read stays true: this one was heard until now.
  s.stream = s.streams = s.streams + 1;
  s.heard = 0; s.tries = 0; s.wait = "silence";
  out.timer = calm ? rules.calmMs : rules.silenceMs;
  // somebody opened it: now. (a request reads anyway.)
  if (e.kind === "hold" && !calm) {
    if (s.ask === 0) s.ask = s.asks = s.asks + 1;
    else s.again = true;
  }
  return out;
}

function watchNext<S>(rules: WatchRules<S>, before: WatchState<S>, e: WatchEvent): WatchDo<S> {
  // a heartbeat changes nothing but the clock.
  const s: WatchState<S> = Object.assign({}, before);
  const out: WatchDo<S> = { state: s, write: null, failed: null, timer: -1 };
  const wait = (what: WatchState<S>["wait"], ms: number): void => { s.wait = what; out.timer = ms; };
  /** a read begun from now on; its number. */
  const read = (): number => {
    if (s.ask !== 0) { s.again = true; return s.asks + 1; }
    return (s.ask = s.asks = s.asks + 1);
  };
  const silence = (): number => (watchCalm(s) ? rules.calmMs : rules.silenceMs);
  const listen = (): void => {
    s.stream = s.streams = s.streams + 1;
    s.heard = 0;
    wait("silence", silence());
  };
  const retry = (): void => {
    s.stream = 0;
    wait("retry", (watchCalm(s) ? watchCalmRetryMs : watchRetryMs)(s.tries));
    s.tries += 1;
  };
  const wanted = (): boolean => s.held || s.job !== null;
  const start = (): void => {
    if (s.stream !== 0 || s.wait === "retry") return;
    s.live = false; s.tries = 0; s.since = s.asks + 1;
    listen();
  };
  const rest = (): void => {
    if (wanted()) return;
    s.stream = 0; s.live = false; s.again = false;
    if (s.ask !== s.peeked) s.ask = 0;
    wait("", 0);
  };
  const fail = (reason: WatchFail): void => {
    if (s.job) out.failed = { request: s.job.request, reason };
    s.job = null; s.write = "";
    rest();
  };

  if (e.kind === "hold") {
    const was = s.held;
    s.held = e.on;
    s.eager = e.on && e.calm !== true;
    if (was === e.on) return out;
    if (e.on) { start(); read(); }
    else rest();
  } else if (e.kind === "peek") {
    if (s.live) return out;
    if (s.ask === 0) read();
    s.peeked = s.ask;
  } else if (e.kind === "request") {
    s.job = { request: e.request, op: e.op, value: e.value, step: "look", from: 0 };
    start();
    s.write = "";
    s.asked = { op: e.op, value: e.value };
    s.job.from = read();
  } else if (e.kind === "settled") {
    if (s.job && s.job.request === e.request) { s.job = null; s.write = ""; rest(); }
  } else if (e.kind === "line") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    if (e.news === null) { retry(); read(); return out; }
    // the second line on: one that greets and hangs up still counts as a failed try.
    if (s.heard !== 0) s.tries = 0;
    if (e.news || (s.heard !== 0 && e.at - s.heard > watchSleptMs + (watchCalm(s) ? rules.calmMs : 0))) read();
    s.heard = e.at;
    wait("silence", silence());
  } else if (e.kind === "ended") {
    if (e.stream !== s.stream || s.stream === 0) return out;
    retry();
    read();
  } else if (e.kind === "timer") {
    const was = s.wait;
    s.wait = "";
    if (was === "retry" && wanted()) { listen(); read(); }
    // it hangs, only this connection does, or we were busy and its lines still
    // wait: they come before the answer to this, which ends it otherwise.
    else if (was === "silence") read();
  } else if (e.kind === "wrote") {
    if (!s.job || s.job.request !== e.request || s.job.step !== "write") return out;
    s.write = "";
    const from = read();
    if (e.status === 200) s.job = Object.assign({}, s.job, { step: "confirm", from });
    else if (e.status === 403) fail("denied");
    else if (e.status < 0 || !rules.traced(s.job.op)) fail("driver");
    else s.job = Object.assign({}, s.job, { step: e.status === 0 ? "unsure" : "refused", from });
  } else if (e.kind === "reply") {
    if (e.ask !== s.ask || s.ask === 0) return out;
    s.ask = 0;
    const snap = e.down === "" ? rules.parse(e.text) : null;
    s.snap = snap;
    s.down = snap ? "" : e.down || "odd";
    s.at = e.at;
    s.live = wanted() && e.ask >= s.since;
    // `wait` "": silent since before this read.
    if (s.live && s.stream !== 0 && (!snap || (s.wait === "" && !s.again))) {
      // a calm stream may have had nothing to say: another, and no waiting.
      if (snap && watchCalm(s)) listen();
      else retry();
    }
    if (s.job && e.ask >= s.job.from) {
      if (s.job.step === "look") {
        const plan = snap ? rules.plan(s.job.op, s.job.value, snap) : ({ fail: "driver" } as const);
        if ("fail" in plan) fail(plan.fail);
        else if (plan.body === "") { s.done = s.job.request; s.job = Object.assign({}, s.job, { step: "confirm" }); }
        else { s.job = Object.assign({}, s.job, { step: "write" }); s.write = s.job.request; out.write = { request: s.job.request, body: plan.body }; }
      } else if (s.job.step !== "write" && snap) {
        const shows = rules.shows(s.job.op, s.job.value, snap);
        if (shows === true) s.done = s.job.request;
        else if (shows !== false) fail(shows.fail);
        else if (s.job.step === "refused") fail("driver");
      }
    }
    if (s.again) { s.again = false; read(); }
  }
  return out;
}
