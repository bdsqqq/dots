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
# the api keys, one a line. they stay in the guest and out of every argv, ours too.
SECRETS = "/run/st-keys"
# made up here, no key of anything: what shows that the argv check sees.
SENTINEL = "/run/argv-sentinel"
MADE_UP = "sentinel-that-opens-nothing-0123456789"
results: list[tuple[str, str, str]] = []
said: list[str] = []


def sh(cmd: str) -> str:
    out = machine.succeed(cmd)
    # all that the driver's log or a failure could quote.
    said.extend((cmd, out))
    return out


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


WATCH = "pgrep -u tester -f '[w]atch-ipn-bus'"


@scenario("tailscale: a connection that works stays, one that goes quiet is replaced")
def _():
    first = until(lambda: sh(WATCH).strip(), 5, "the event stream")
    time.sleep(12)
    assert sh(WATCH).strip() == first, "replaced for nothing"
    # only this curl hangs; the daemon is fine. a stopped process dies once it may run.
    sh(f"kill -STOP {first}")
    time.sleep(8)
    sh(f"kill -CONT {first}")
    until(lambda: (lambda now: now and now != first)(machine.execute(WATCH)[1].strip()), 8, "another one")
    shows("tailscale", "login", 5)


# signed out, the shell sends no change: the ones tailscale.ts tsPlan makes, by hand.
@scenario("tailscale: the daemon takes these edits from its operator, and only from them")
def _():
    def edit(body: dict) -> str:
        return sh(f"echo '{json.dumps(body)}' | as-user curl -s -o /tmp/said -w '%{{http_code}}' --unix-socket {SOCKET} -X PATCH -d @- {PREFS}")
    def prefs() -> dict:
        return json.loads(sh(f"curl -s --unix-socket {SOCKET} {PREFS}"))
    run = {"WantRunning": True, "WantRunningSet": True}
    assert edit(run) == "403"
    sh("tailscale set --operator=tester")
    assert edit(run) == "200" and prefs()["WantRunning"] is True
    assert edit({**run, "WantRunning": False}) == "200" and prefs()["WantRunning"] is False
    node = {"ExitNodeID": "nMadeUp", "ExitNodeIDSet": True, "ExitNodeIP": "", "ExitNodeIPSet": True}
    auto = {"AutoExitNode": "any", "AutoExitNodeSet": True}
    chosen = lambda: (prefs().get("AutoExitNode", ""), prefs()["ExitNodeID"])
    assert edit(node) == "200" and chosen() == ("", "nMadeUp"), chosen()
    assert edit({**node, "ExitNodeID": ""}) == "200" and chosen() == ("", ""), chosen()
    # with automatic choice on and nothing picked yet, naming that too loses our node.
    for body, wanted in ((node, "nMadeUp"), ({**node, "AutoExitNode": "", "AutoExitNodeSet": True}, ""), ({**node, "ExitNodeID": ""}, "")):
        assert edit({**auto, "ExitNodeID": "auto:any", "ExitNodeIDSet": True}) == "200" and chosen() == ("any", "auto:any"), chosen()
        until(lambda: state("tailscale")["exitNodeAuto"] is True, 5, "automatic choice shown")
        assert edit(body) == "200" and chosen() == ("", wanted), (body, chosen())
    until(lambda: state("tailscale")["exitNodeAuto"] is False, 5, "automatic choice over")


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
PORTS = {A: 8384, B: 8385}
FIND_KEY = "s#.*<apikey>\\(.*\\)</apikey>.*#%s#p"
JUST_KEY = FIND_KEY % "\\1"
KEY_HEADER = FIND_KEY % 'header = "X-API-Key: \\1"'


def rest(home: str, method: str, path: str, body=None) -> object:
    port = PORTS[home]
    data = f"-d '{json.dumps(body)}'" if body is not None else ""
    out = sh(f"sed -n '{KEY_HEADER}' {home}/config.xml | curl -sf -K - -X {method} {data} 'http://127.0.0.1:{port}/rest/{path}'")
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
        sh(f"umask 077; sed -n '{JUST_KEY}' {home}/config.xml >> {SECRETS}; test -s {SECRETS}")
    sh(f"echo {MADE_UP} > {SENTINEL}")
    # the shell that wrote it had it in its argv: gone before anyone looks.
    until(lambda: machine.execute(f"grep -alF -f {SENTINEL} /proc/[0-9]*/cmdline")[1] == "", 5, "the sentinel's writer gone")
    # from here on: any process with a key in its argv, looked for as fast as the machine can.
    sh(f"systemd-run --unit=argv-watch --setenv=PATH=$PATH $(command -v sh) -c 'while sleep .01; do grep -asqF -f {SECRETS} -f {SENTINEL} /proc/[0-9]*/cmdline && echo seen >> /run/argv-leaks; done'")
    shows("syncthing", "gone", 10)
    for home in (A, B):
        start(home)
        ids[home] = rest(home, "GET", "system/status")["myID"]
    for home, other, port, listen in ((A, B, 8384, 22001), (B, A, 8385, 22000)):
        rest(home, "POST", "config/devices", {"deviceID": ids[other], "name": "other", "addresses": [f"tcp://127.0.0.1:{listen}"]})
        rest(home, "POST", "config/folders", {"id": "vm-files", "label": "<b>files</b>", "path": f"/home/tester/files-{port}", "devices": [{"deviceID": ids[other]}]})
    until(lambda: state("syncthing")["phase"] == "synced" and any(f["name"] == "<b>files</b>" for f in state("syncthing")["folders"]), 60, f"synced, now {state('syncthing')}")


def paused() -> list[bool]:
    return [d["paused"] for d in rest(A, "GET", "config/devices") if d["deviceID"] != ids[A]]


@scenario("syncthing: pause and resume land in its own config")
def _():
    applied("syncthing", "setPaused", True)
    assert paused() == [True] and state("syncthing")["phase"] == "paused" and state("syncthing")["paused"] == "all"
    applied("syncthing", "setPaused", False)
    assert paused() == [False] and state("syncthing")["paused"] == "none"


@scenario("syncthing: with one of two devices paused, resume all and pause all both still do something")
def _():
    # one that is never there.
    sh("as-user syncthing generate --home=/home/tester/third --no-port-probing")
    third = sh("as-user syncthing device-id --home=/home/tester/third").strip()
    rest(A, "POST", "config/devices", {"deviceID": third, "name": "third"})
    for op in (False, True):
        rest(A, "POST", f"system/pause?device={third}")
        until(lambda: state("syncthing")["paused"] == "some" and state("syncthing")["devicesPaused"] == 1, 8, f"some, now {state('syncthing')}")
        applied("syncthing", "setPaused", op)
        assert paused() == [op, op] and state("syncthing")["paused"] == ("all" if op else "none"), (paused(), state("syncthing"))
        rest(A, "POST", "system/resume")
    rest(A, "DELETE", f"config/devices/{third}")
    until(lambda: state("syncthing")["phase"] == "synced", 30, "synced again")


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


def activations() -> list[dict]:
    lines = sh("journalctl -b --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service | grep -a 'launcher: {' || true").splitlines()
    return [json.loads(line[line.index("launcher: ") + 10:].split("\x1b")[0]) for line in lines]


# a question opened and answered by one long press isn't one.
@scenario("the launcher: holding return opens a question, only another press answers it")
def _():
    try:
        # displays' command stands for all the others.
        for words, id in (("turn off tailscale", "tailscale-off"), ("turn off built-in display", "builtin-display-off"), ("pause syncing", "syncthing-pause")):
            seen = len(activations())
            sh("as-user qs ipc call launcher open")
            time.sleep(2)
            machine.send_chars(words)
            time.sleep(1.5)
            machine.send_monitor_command("sendkey ret 2500")
            time.sleep(4)
            got = [(a["outcome"], a["target"]) for a in activations()[seen:]]
            assert got == [("entered", f"command:{id}")], got
            assert paused() == [False], "one long press paused everything"
            if id == "syncthing-pause":
                machine.send_key("ret")
                until(lambda: paused() == [True], 10, "paused by a second press")
                until(lambda: ipc("read", "syncthing")["pending"] is None, 10, "settled")
                applied("syncthing", "setPaused", False)
            machine.execute("as-user qs ipc call launcher close")
            time.sleep(1)
    finally:
        machine.execute("as-user qs ipc call launcher close")
        ipc("detail", "syncthing")
    shows("syncthing", "synced", 20)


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


def close() -> None:
    sh("as-user qs ipc call control-center toggleControlCenter")
    until(lambda: machine.execute("pgrep -u tester -x curl")[1] == "", 8, "no curl")


def decoy(port: int) -> str:
    # whatever is sent there, which may be a key: only its size leaves the guest.
    heard = f"/run/decoy-{port}"
    sh(f"systemd-run --unit=decoy-{port} --property=UMask=0077 $(command -v socat) -u TCP-LISTEN:{port},bind=127.0.0.1,reuseaddr,fork OPEN:{heard},creat,append")
    until(lambda: machine.execute(f"ss -Hltn 'sport = :{port}' | grep .")[0] == 0, 5, "the decoy")
    return heard


def heard(file: str) -> bool:
    return machine.execute(f"test -s {file}")[0] == 0


@scenario("syncthing: another port and key, or no GUI, between two openings: the old ones are never used again")
def _():
    config = f"{A}/config.xml"
    close()
    sh("systemctl stop st-a")
    # the new key goes by files and builtins only.
    sh(f"umask 077; {{ printf 's#<apikey>.*</apikey>#<apikey>'; head -c 48 /dev/urandom | base64 -w0 | tr -d +/= | tee -a {SECRETS}; printf '</apikey>#\n'; }} > /run/st.sed; echo >> {SECRETS}; sed -i -f /run/st.sed -e 's#<address>127.0.0.1:8384</address>#<address>127.0.0.1:8386</address>#' {config}")
    assert sh(f"grep -c 127.0.0.1:8386 {config}").strip() == "1"
    PORTS[A] = 8386
    old = decoy(8384)
    start(A)
    ipc("detail", "syncthing")
    until(lambda: (lambda s: s["live"] and s["phase"] in ("synced", "alone"))(state("syncthing")), 20, f"the new one, now {state('syncthing')}")
    applied("syncthing", "setPaused", True)
    assert paused() == [True]
    applied("syncthing", "setPaused", False)
    assert not heard(old), "the old address was asked"
    # its GUI off, and somebody else at the port.
    close()
    sh("systemctl stop st-a")
    sh(f"sed -i 's#<gui enabled=\"true\"#<gui enabled=\"false\"#' {config}; grep -q '<gui enabled=\"false\"' {config}")
    new = decoy(8386)
    ipc("detail", "syncthing")
    shows("syncthing", "refused", 10)
    assert ipc("invoke", "syncthing", "setPaused", "true") == {"error": "unavailable"}
    time.sleep(8)
    assert not heard(new) and not heard(old), "asked with the GUI off"
    # on again while it's open; and the decoys do hear.
    for port, file in ((8384, old), (8386, new)):
        machine.execute(f"curl -s -m 1 http://127.0.0.1:{port}/")
        assert heard(file), "the decoy is deaf"
        sh(f"systemctl stop decoy-{port}")
    sh(f"sed -i 's#<gui enabled=\"false\"#<gui enabled=\"true\"#' {config}")
    start(A)
    shows("syncthing", "synced", 40)


@scenario("closed, nothing runs; the keys and ids are in no log, answer or argv")
def _():
    shell = sh("journalctl -b --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service")
    answers = json.dumps(ipc("read", "syncthing"))
    # after the hang above, the next long poll may be 5 s away.
    until(lambda: machine.execute("pgrep -u tester -x curl")[1], 8, "a curl")
    argvs = "".join(sh("for p in $(pgrep -u tester -x curl); do tr '\\0' ' ' < /proc/$p/cmdline || true; done") for _ in range(40))
    assert "-K" in argvs, "never saw a curl"
    for id in ids.values():
        assert id not in shell + answers + argvs, "an id is out"
    # any process at all since there are keys, ours included; and that this would have seen one.
    assert machine.execute("test -e /run/argv-leaks")[0] != 0, "a key was in an argv"
    assert sh(f"journalctl -b --no-pager | grep -acFf {SECRETS} || true").strip() == "0", "a key is in the journal"
    # the sentinel, and never a key, to show that it looks: also at the second file of two.
    sh(f"bash -c 'exec -a {MADE_UP} bash -c \"sleep 1; :\"'")
    until(lambda: machine.execute("test -s /run/argv-leaks")[0] == 0, 5, "the sentinel seen")
    sh("systemctl stop argv-watch")
    # last, as it brings them here: nothing the driver ran or got back had one.
    keys = machine.execute(f"cat {SECRETS}")[1].split()
    assert len(keys) == 3 and all(len(k) > 20 for k in keys)
    assert not [1 for k in keys for line in said if k in line], "a key went through the driver"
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
