/**
 * stand-ins for tailscaled's LocalAPI and Syncthing's REST API, to run the
 * real providers against: same paths and shapes as 1.104.6 and 2.1.7, every
 * name, id and key made up.
 *
 *   node --experimental-strip-types fakes.ts <dir>
 *
 * they listen on <dir>/tailscaled.sock and on 127.0.0.1 at the port that
 * <dir>/syncthing/config.xml names (run the shell with XDG_CONFIG_HOME=<dir>),
 * and are told what to be through <dir>/control.sock: `POST /tailscale` or
 * `/syncthing` with a patch of `ts` or `st` below. every request goes to
 * <dir>/requests.log, without headers.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";

const dir = process.argv[2]!;
const log = (line: string): void => appendFileSync(join(dir, "requests.log"), line + "\n");
const body = async (q: IncomingMessage): Promise<string> => {
  let text = "";
  for await (const part of q) text += part;
  return text;
};
const json = (r: ServerResponse, v: unknown, code = 200): void => {
  r.writeHead(code, { "Content-Type": "application/json" });
  r.end(JSON.stringify(v, null, "\t") + "\n");
};
/** (re)start or stop listening; connections go with it, as when a daemon dies. */
function listening(server: Server, up: boolean, at: string | number): void {
  if (up === server.listening) return;
  if (up) {
    if (typeof at === "number") return void server.listen(at, "127.0.0.1");
    if (existsSync(at)) unlinkSync(at);
    server.listen(at);
  } else {
    server.close();
    server.closeAllConnections();
  }
}

// ---- tailscaled.

const states = ["NoState", "InUseOtherUser", "NeedsLogin", "NeedsMachineAuth", "Stopped", "Starting", "Running"];
const ts = {
  // `mute`: the event stream alone says nothing more. `lose`: a change happens, its answer never comes.
  up: true, hangs: false, mute: false, lose: false, operator: true, backend: "Running", exit: "", auto: "", slow: 0,
  tailnet: "made-up.example",
  peers: [
    { id: "nFakeLamp", name: "lamp", online: true },
    { id: "nFakeAttic", name: "attic", online: false },
    { id: "nFakeMarkup", name: "", host: "<b>bold</b> <img src=x>", online: true },
  ] as { id: string; name: string; online: boolean; host?: string }[],
};
const watchers = new Set<ServerResponse>();
const tell = (n: object): void => { if (!ts.hangs && !ts.mute) for (const w of watchers) w.write(JSON.stringify({ Version: "1.104.6", ...n }) + "\n"); };
setInterval(() => tell({ Engine: { RBytes: 1, WBytes: 1, NumLive: 0, LiveDERPs: 1, LivePeers: {} } }), 2000);

const tailscaled = createServer(async (q, r) => {
  const path = new URL(q.url!, "http://x").pathname.replace("/localapi/v0/", "");
  const sent = await body(q);
  log(`tailscale ${q.method} ${path} ${sent}`.trim());
  if (ts.hangs) return;
  if (path === "watch-ipn-bus") {
    r.writeHead(200, { "Content-Type": "application/json" });
    watchers.add(r);
    r.on("close", () => watchers.delete(r));
    r.write(JSON.stringify({ Version: "1.104.6", SessionID: "made-up", State: states.indexOf(ts.backend) }) + "\n");
  } else if (path === "status") {
    const Peer = Object.fromEntries(ts.peers.map((p) => [`nodekey:${p.id}`, { ID: p.id, HostName: p.host ?? p.name, DNSName: p.name ? `${p.name}.made-up.ts.net.` : "", Online: p.online, ExitNodeOption: true }]));
    json(r, { Version: "1.104.6", BackendState: ts.backend, AuthURL: "", Self: { ID: "nFakeSelf", Online: true }, CurrentTailnet: { Name: ts.tailnet }, Peer });
  } else if (path === "prefs" && q.method === "PATCH") {
    if (!ts.operator) return void r.writeHead(403).end("prefs write access denied\n");
    const p = JSON.parse(sent);
    if (ts.lose) q.socket.destroy();
    else json(r, {});
    setTimeout(() => {
      if (p.WantRunningSet) { ts.backend = p.WantRunning ? "Running" : "Stopped"; tell({ State: states.indexOf(ts.backend) }); }
      // ipnlocal's adjustEditPrefsLocked.
      if (p.ExitNodeIDSet) { ts.exit = p.AutoExitNodeSet && p.AutoExitNode === "" && ts.exit === "auto:any" ? "" : p.ExitNodeID; ts.auto = ""; tell({ Prefs: {} }); }
    }, ts.slow);
  } else if (path === "prefs") json(r, { WantRunning: ts.backend === "Running", ExitNodeID: ts.exit, ExitNodeIP: "", ...(ts.auto ? { AutoExitNode: ts.auto } : {}) });
  else r.writeHead(404).end();
});

// ---- syncthing.

const st = {
  // `lose`: as above. `readMs`: how long folders and devices take to answer.
  up: true, hangs: false, lose: false, readMs: 0, port: 18384, key: "made-up-key-1", scanMs: 1500, slow: 0,
  folders: [
    { id: "fake-notes", label: "notes", paused: false, state: "idle", need: 0, items: 0, size: 5000, errors: 0, error: "" },
    { id: "fake-markup", label: "<b>bold</b> <img src=x>", paused: false, state: "idle", need: 0, items: 0, size: 1000, errors: 0, error: "" },
  ],
  devices: { "FAKE-1": { connected: true, paused: false }, "FAKE-2": { connected: false, paused: false } } as Record<string, { connected: boolean; paused: boolean }>,
};
let started = new Date().toISOString();
let happened: { id: number; type: string }[] = [];
let polls: (() => void)[] = [];
const happen = (type: string): void => {
  happened.push({ id: happened.length + 1, type });
  const waiting = polls;
  polls = [];
  for (const wake of waiting) wake();
};
const writeConfig = (): void => {
  mkdirSync(join(dir, "syncthing"), { recursive: true });
  const at = join(dir, "syncthing/config.xml");
  writeFileSync(at + ".new", `<configuration version="52">\n    <gui enabled="true" tls="false">\n        <address>127.0.0.1:${st.port}</address>\n        <apikey>${st.key}</apikey>\n    </gui>\n</configuration>\n`, { mode: 0o600 });
  renameSync(at + ".new", at);
};
writeConfig();

const syncd = createServer((q, r) => {
  const url = new URL(q.url!, "http://x");
  const path = url.pathname.replace("/rest/", "");
  log(`syncthing ${q.method} ${path} ${url.search}`.trim());
  if (st.hangs) return;
  if (q.headers["x-api-key"] !== st.key) return void r.writeHead(403).end("Forbidden\n");
  const folder = st.folders.find((f) => f.id === url.searchParams.get("folder"));
  if (path === "events") {
    const since = Number(url.searchParams.get("since") ?? 0);
    const send = (): void => json(r, url.searchParams.get("limit") === "1" ? happened.slice(-1) : happened.filter((e) => e.id > since));
    const wait = Number(url.searchParams.get("timeout")) * 1000;
    if (wait === 0 || happened.length > since) return send();
    const over = setTimeout(() => { polls = polls.filter((p) => p !== wake); if (!st.hangs) send(); }, wait);
    const wake = (): void => { clearTimeout(over); send(); };
    polls.push(wake);
  } else if (path === "system/status") json(r, { startTime: started });
  else if (path === "config/folders") setTimeout(() => json(r, st.folders.map((f) => ({ id: f.id, label: f.label, paused: f.paused }))), st.readMs);
  else if (path === "system/connections") setTimeout(() => json(r, { total: {}, connections: st.devices }), st.readMs);
  else if (path === "db/status" && folder) json(r, { state: folder.state, errors: folder.errors, needBytes: folder.need, needTotalItems: folder.items, globalBytes: folder.size, error: folder.error });
  else if (q.method === "POST" && (path === "system/pause" || path === "system/resume")) {
    setTimeout(() => {
      for (const d of Object.values(st.devices)) d.paused = path === "system/pause";
      if (st.lose) q.socket.destroy();
      else r.end();
      happen("ConfigSaved");
    }, st.slow);
  } else if (q.method === "POST" && path === "db/scan" && folder) {
    folder.state = "scanning";
    happen("StateChanged");
    setTimeout(() => { folder.state = "idle"; happen("StateChanged"); r.end(); }, st.scanMs);
  } else r.writeHead(404).end();
});
const place = (): void => {
  listening(tailscaled, ts.up, join(dir, "tailscaled.sock"));
  listening(syncd, st.up, st.port);
};
place();

// ---- what they are told.

const control = join(dir, "control.sock");
if (existsSync(control)) unlinkSync(control);
createServer(async (q, r) => {
  const patch = JSON.parse(await body(q));
  if (q.url === "/tailscale") {
    Object.assign(ts, patch);
    place();
    if ("exit" in patch || "auto" in patch) tell({ Prefs: {} });
    if ("backend" in patch) tell({ State: states.indexOf(ts.backend) });
    if ("peers" in patch) tell({ PeersChanged: [{}] });
  } else if (q.url === "/syncthing") {
    // a restart: event ids start over.
    if (patch.up === true && !st.up) { happened = []; started = new Date().toISOString(); }
    Object.assign(st, patch);
    if ("key" in patch) writeConfig();
    place();
    if ("folders" in patch || "devices" in patch) happen("StateChanged");
  }
  r.end("ok\n");
}).listen(control);
