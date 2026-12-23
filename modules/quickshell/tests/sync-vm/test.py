# tailscale and syncthing against the real daemons: tailscaled that was never
# signed in, and two Syncthings that sync with each other. what the shell says
# against what they say, through stops, restarts and hangs (SIGSTOP). machine
# and helpers: ../displays-vm/test.nix. any FAIL fails the build, at the end.
import json
import os
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
SOCKET = "/var/run/tailscale/tailscaled.sock"
PREFS = "http://local-tailscaled.sock/localapi/v0/prefs"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def ipc(*args: str) -> dict:
    return json.loads(sh("as-user qs ipc call controls " + " ".join(f"'{a}'" for a in args)))


def state(id: str) -> dict:
    return ipc("read", id)["state"]


def until(pred, timeout: float, what: str):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = pred()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(0.2)
    raise AssertionError(f"timed out after {timeout}s waiting for {what} (last: {last!r})")


def shows(id: str, phase: str, timeout: float) -> None:
    until(lambda: (lambda s: s["live"] and s["phase"] == phase)(state(id)), timeout, f"{id} {phase}, now {state(id)}")


def applied(id: str, op: str, value) -> None:
    r = ipc("invoke", id, op, json.dumps(value))
    assert "accepted" in r, r
    until(lambda: ipc("status", r["accepted"])["phase"] == "applied", 16, f"{op} applied, now {ipc('status', r['accepted'])}")


def scenario(name: str):
    def run(f):
        try:
            f()
            results.append(("PASS", name, ""))
        except Exception as e:  # noqa: BLE001
            results.append(("FAIL", name, str(e)))
        print(*results[-1])
        return f
    return run


machine.start()
machine.wait_for_unit("tailscaled.service")
until(lambda: ipc("read", "tailscale"), 120, "the shell")


@scenario("tailscale: never signed in says so, and there's nothing to switch")
def _():
    ipc("detail", "tailscale")
    shows("tailscale", "login", 10)
    assert state("tailscale")["connected"] is None
    assert ipc("invoke", "tailscale", "setConnected", "true") == {"error": "unavailable"}


# signed out, the shell sends no change: the ones tailscale.ts tsPlan makes, by hand.
@scenario("tailscale: the daemon takes these edits from its operator, and only from them")
def _():
    def edit(body: dict) -> str:
        return sh(f"as-user curl -s -o /tmp/said -w '%{{http_code}}' --unix-socket {SOCKET} -X PATCH -d '{json.dumps(body)}' {PREFS}")
    def prefs() -> dict:
        return json.loads(sh(f"curl -s --unix-socket {SOCKET} {PREFS}"))
    run = {"WantRunning": True, "WantRunningSet": True}
    assert edit(run) == "403"
    sh("tailscale set --operator=tester")
    assert edit(run) == "200" and prefs()["WantRunning"] is True
    assert edit({**run, "WantRunning": False}) == "200" and prefs()["WantRunning"] is False
    node = {"ExitNodeID": "nMadeUp", "ExitNodeIDSet": True, "ExitNodeIP": "", "ExitNodeIPSet": True, "AutoExitNode": "", "AutoExitNodeSet": True}
    assert edit(node) == "200" and prefs()["ExitNodeID"] == "nMadeUp"
    assert edit({**node, "ExitNodeID": ""}) == "200" and prefs()["ExitNodeID"] == ""


@scenario("tailscale: a stop, a start and a hang show within seconds")
def _():
    sh("systemctl stop tailscaled")
    shows("tailscale", "gone", 5)
    sh("systemctl start tailscaled")
    shows("tailscale", "login", 12)
    time.sleep(3)
    sh("systemctl kill -s STOP tailscaled")
    shows("tailscale", "silent", 12)
    sh("systemctl kill -s CONT tailscaled")
    shows("tailscale", "login", 12)


# two of them, on one machine: ours where the shell looks, and another.
A, B = "/home/tester/.config/syncthing", "/home/tester/other"
KEYS: dict[str, str] = {}


def rest(home: str, method: str, path: str, body=None) -> object:
    port = 8384 if home == A else 8385
    data = f"-d '{json.dumps(body)}'" if body is not None else ""
    out = sh(f"curl -sf -X {method} -H 'X-API-Key: {KEYS[home]}' {data} 'http://127.0.0.1:{port}/rest/{path}'")
    return json.loads(out) if method == "GET" else None


def start(home: str) -> None:
    unit = "st-a" if home == A else "st-b"
    sh(f"systemd-run --unit={unit} --uid=tester --setenv=HOME=/home/tester --setenv=STNOUPGRADE=1 $(command -v syncthing) serve --home={home} --no-browser --no-restart")
    until(lambda: rest(home, "GET", "system/status"), 40, f"{unit} up")


ids: dict[str, str] = {}


@scenario("syncthing: absent, then up to date with the other one")
def _():
    ipc("detail", "syncthing")
    shows("syncthing", "refused", 10)
    for home, port, listen in ((A, 8384, 22000), (B, 8385, 22001)):
        sh(f"as-user mkdir -p {home} /home/tester/files-{port}; as-user syncthing generate --home={home} --no-port-probing")
        sh(f"sed -i 's#<address>127.0.0.1:[0-9]*</address>#<address>127.0.0.1:{port}</address>#; s#<listenAddress>.*</listenAddress>#<listenAddress>tcp://127.0.0.1:{listen}</listenAddress>#; s#<globalAnnounceEnabled>true#<globalAnnounceEnabled>false#; s#<localAnnounceEnabled>true#<localAnnounceEnabled>false#; s#<relaysEnabled>true#<relaysEnabled>false#; s#<natEnabled>true#<natEnabled>false#' {home}/config.xml")
        KEYS[home] = sh(f"sed -n 's#.*<apikey>\\(.*\\)</apikey>.*#\\1#p' {home}/config.xml").strip()
    shows("syncthing", "gone", 10)
    for home in (A, B):
        start(home)
        ids[home] = rest(home, "GET", "system/status")["myID"]
    for home, other, port, listen in ((A, B, 8384, 22001), (B, A, 8385, 22000)):
        rest(home, "POST", "config/devices", {"deviceID": ids[other], "name": "other", "addresses": [f"tcp://127.0.0.1:{listen}"]})
        rest(home, "POST", "config/folders", {"id": "vm-files", "label": "<b>files</b>", "path": f"/home/tester/files-{port}", "devices": [{"deviceID": ids[other]}]})
    until(lambda: state("syncthing")["phase"] == "synced" and any(f["name"] == "<b>files</b>" for f in state("syncthing")["folders"]), 60, f"synced, now {state('syncthing')}")


@scenario("syncthing: pause and resume land in its own config")
def _():
    paused = lambda: [d["paused"] for d in rest(A, "GET", "config/devices") if d["deviceID"] != ids[A]]
    applied("syncthing", "setPaused", True)
    assert paused() == [True] and state("syncthing")["phase"] == "paused"
    applied("syncthing", "setPaused", False)
    assert paused() == [False] and state("syncthing")["paused"] is False


@scenario("syncthing: a rescan finds what the watcher was told to miss, and what comes in is shown")
def _():
    folder = next(f for f in rest(A, "GET", "config/folders") if f["id"] == "vm-files")
    rest(A, "PUT", "config/folders/vm-files", {**folder, "fsWatcherEnabled": False, "rescanIntervalS": 0})
    time.sleep(2)
    sh("as-user sh -c 'echo hello > /home/tester/files-8384/new'")
    time.sleep(3)
    assert rest(A, "GET", "db/status?folder=vm-files")["localFiles"] == 0
    applied("syncthing", "rescan", None)
    until(lambda: rest(A, "GET", "db/status?folder=vm-files")["localFiles"] == 1, 20, "the new file")
    # the other way, slowly enough to see it move.
    rest(A, "PATCH", "config/options", {"maxRecvKbps": 4000, "limitBandwidthInLan": True})
    sh("as-user dd if=/dev/urandom of=/home/tester/files-8385/big bs=1M count=24 status=none")
    rest(B, "POST", "db/scan?folder=vm-files")
    seen = until(lambda: (lambda s: s if s["phase"] == "syncing" and s["percent"] < 99 else None)(state("syncthing")), 40, "syncing")
    assert 0 <= seen["percent"] < 99, seen
    shows("syncthing", "synced", 60)


@scenario("syncthing: a stop, a start and a hang show within seconds")
def _():
    sh("systemctl stop st-a")
    shows("syncthing", "gone", 6)
    start(A)
    until(lambda: state("syncthing")["phase"] in ("synced", "alone"), 12, "back")
    sh("systemctl kill -s STOP st-a")
    shows("syncthing", "silent", 13)
    sh("systemctl kill -s CONT st-a")
    until(lambda: state("syncthing")["phase"] in ("synced", "alone"), 12, "back again")


@scenario("closed, nothing runs; the key and ids are in no log, answer or argv")
def _():
    said = json.dumps(ipc("read", "syncthing")) + sh("journalctl -b --no-pager _UID=1000 -o cat | grep -v '^\\[' || true")
    shell = sh("journalctl -b --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service")
    for _ in range(40):
        said += sh("for p in $(pgrep -x curl); do tr '\\0' ' ' < /proc/$p/cmdline || true; done")
    for secret in (KEYS[A], ids[A], ids[B]):
        assert secret not in shell and secret not in json.dumps(ipc("read", "syncthing")), "in the shell's words"
    assert KEYS[A] not in said, "the key is out"
    sh("as-user qs ipc call control-center toggleControlCenter")
    until(lambda: machine.execute("pgrep -x curl")[1] == "", 5, "no curl")
    time.sleep(5)
    assert machine.execute("pgrep -x curl")[1] == ""
    assert "TypeError" not in shell and "ReferenceError" not in shell


text = "\n".join(" ".join(r).strip() for r in results)
print(text)
(OUT / "results.txt").write_text(text + "\n")
(OUT / "quickshell.log").write_text(sh("journalctl -b --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service"))
assert not [r for r in results if r[0] == "FAIL"], text
