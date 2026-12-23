/**
 * a stand-in for tailscaled's LocalAPI, to run the real provider and curl
 * against: same paths and shapes as 1.104.6, every name made up.
 *
 *   node --experimental-strip-types fakes.ts <dir>
 *
 * it listens on <dir>/tailscaled.sock and is told what to be through
 * <dir>/control.sock: `POST /tailscale` with a patch of `ts` below. every
 * request it gets goes to <dir>/requests.log, without headers.
 */
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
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
function listening(server: Server, up: boolean, at: string): void {
  if (up === server.listening) return;
  if (up) {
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
  up: true, hangs: false, operator: true, backend: "Running", exit: "", slow: 0,
  tailnet: "made-up.example",
  peers: [
    { id: "nFakeLamp", name: "lamp", online: true },
    { id: "nFakeAttic", name: "attic", online: false },
    { id: "nFakeMarkup", name: "", host: "<b>bold</b> <img src=x>", online: true },
  ] as { id: string; name: string; online: boolean; host?: string }[],
};
const watchers = new Set<ServerResponse>();
const tell = (n: object): void => { if (!ts.hangs) for (const w of watchers) w.write(JSON.stringify({ Version: "1.104.6", ...n }) + "\n"); };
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
    json(r, {});
    setTimeout(() => {
      if (p.WantRunningSet) { ts.backend = p.WantRunning ? "Running" : "Stopped"; tell({ State: states.indexOf(ts.backend) }); }
      if (p.ExitNodeIDSet) { ts.exit = p.ExitNodeID; tell({ Prefs: {} }); }
    }, ts.slow);
  } else if (path === "prefs") json(r, { WantRunning: ts.backend === "Running", ExitNodeID: ts.exit, ExitNodeIP: "" });
  else r.writeHead(404).end();
});
const place = (): void => listening(tailscaled, ts.up, join(dir, "tailscaled.sock"));
place();

// ---- what they are told.

const control = join(dir, "control.sock");
if (existsSync(control)) unlinkSync(control);
createServer(async (q, r) => {
  const patch = JSON.parse(await body(q));
  if (q.url === "/tailscale") {
    Object.assign(ts, patch);
    place();
    if ("backend" in patch) tell({ State: states.indexOf(ts.backend) });
    if ("peers" in patch) tell({ PeersChanged: [{}] });
  }
  r.end("ok\n");
}).listen(control);
