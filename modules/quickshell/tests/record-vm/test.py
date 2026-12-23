# screen recording on real niri (tty backend, vkms), systemd's user manager and
# a PipeWire of its own: what the tile says against the unit, the encoder and
# the files. a microphone plays 1000 Hz throughout and the speakers 440 Hz, so
# a file tells what was heard. machine and helpers' setup:
# ../displays-vm/test.nix. without a VM, and what window titles make of a file's
# name: ./sandbox.nix. any FAIL fails the build, after every scenario ran.
import json
import os
import shlex
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
SHOTS = "/home/bdsqqq/commonplace/01_files/_utilities/screenshots"
VKMS = "/sys/kernel/config/vkms/qs/connectors"
UNIT = "screen-recording.service"
RUN = "/run/user/1000/cleanshot-niri"
MIC, SPEAKERS = 1000, 440
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def quiet(cmd: str) -> str:
    return machine.execute(cmd)[1].strip()


def user(cmd: str) -> str:
    return sh("as-user " + cmd)


def ipc(*args: str) -> str:
    return user("qs ipc call controls " + " ".join(shlex.quote(a) for a in args)).strip()


def read() -> dict:
    return json.loads(ipc("read", "record"))


def state() -> dict:
    return read()["state"]


def invoke(op: str, value) -> str:
    r = json.loads(ipc("invoke", "record", op, json.dumps(value)))
    assert "accepted" in r, r
    return r["accepted"]


def status(request: str) -> dict:
    return json.loads(ipc("status", request))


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


def settled(request: str, timeout: float = 60) -> dict:
    return until(lambda: (s := status(request)).get("phase") != "pending" and s, timeout, f"{request} settled")


def start() -> None:
    s = settled(invoke("setRecording", True))
    assert s["phase"] == "applied", (s, read(), unit_log())


def stop() -> str:
    """stops through the tile; the file it says it saved."""
    s = settled(invoke("setRecording", False))
    assert s["phase"] == "applied", (s, read(), unit_log())
    assert not encoders(), encoders()
    return f"{SHOTS}/{state()['last']}"


def files() -> set[str]:
    return set(quiet(f"find {SHOTS} -name '*.mp4'").splitlines())


def encoders() -> list[int]:
    return [int(x) for x in quiet("pgrep -u tester -x 'wf-recorder|.wf-recorder-wr'").split()]


def unit(prop: str) -> str:
    return quiet(f"systemctl --user -M tester@ show {UNIT} -P {prop}")


def unit_log() -> str:
    """what the unit said last, without x264's."""
    return quiet(f"journalctl -q --no-pager -o cat -n 60 _SYSTEMD_USER_UNIT={UNIT} | grep -v libx264 | tail -n 15")


def probe(path: str) -> dict:
    """what ffprobe says; it must have decodable frames."""
    q = shlex.quote(path)
    j = json.loads(sh(f"ffprobe -v error -count_frames -show_entries stream=codec_type,width,height,nb_read_frames:format=duration -of json {q}"))
    v = [s for s in j["streams"] if s["codec_type"] == "video"][0]
    assert int(v["nb_read_frames"]) > 0, j
    return {"size": (v["width"], v["height"]), "frames": int(v["nb_read_frames"]), "seconds": float(j["format"]["duration"]), "sound": len(j["streams"]) > 1}


heard: list[str] = []


def hears(path: str, what: str) -> dict:
    """the speakers' loudness; the microphone must not be there, ever."""
    got = json.loads(sh(f"python3 /tmp/t/tone.py {shlex.quote(path)} {SPEAKERS} {MIC}")) or {}
    speakers, mic = got.get(str(SPEAKERS), 0.0), got.get(str(MIC), 0.0)
    heard.append(f"{what}: speakers {speakers}, mic {mic}, track {bool(got)}")
    assert mic < 0.002, f"THE MICROPHONE IS IN IT: {got}"
    return {"speakers": speakers, "mic": mic, "track": bool(got)}


# ---- the graph


def dump() -> list[dict]:
    return json.loads(user("pw-dump"))


def props(o: dict) -> dict:
    return (o.get("info") or {}).get("props") or {}


def node(name: str, cls: str) -> dict:
    return [o for o in dump() if o["type"].endswith(":Node") and str(props(o).get("node.name")) == name and props(o).get("media.class") == cls][0]


def make(name: str, cls: str) -> dict:
    escaped = json.dumps(name)
    args = f'{{ factory.name=support.null-audio-sink node.name={escaped} media.class={cls} object.linger=true audio.position=[FL FR] monitor.channel-volumes=true }}'
    user(f"pw-cli create-node adapter {shlex.quote(args)}")
    return until(lambda: node(name, cls), 5, f"{name} made")


def destroy(n: dict) -> None:
    machine.execute(f"as-user pw-cli destroy {n['id']}")


tones = 0


def play(hz: int, n: dict) -> None:
    """a tone into both inputs of a node, linked by hand."""
    global tones
    tones += 1
    name = f"tone{hz}-{tones}"
    sh(f"systemd-run --quiet --collect --unit={name} -p User=tester -E XDG_RUNTIME_DIR=/run/user/1000 -E PATH=/run/current-system/sw/bin -- "
       f"bash -c 'python3 /tmp/t/tone-gen.py {hz} | pw-cat -p --raw --rate 48000 --channels 2 --format s16 --target 0 -P \"{{ node.name={name} }}\" -'")

    def link():
        d = dump()
        me = [o["id"] for o in d if o["type"].endswith(":Node") and props(o).get("node.name") == name][0]
        port = lambda nid, way, ch: [o["id"] for o in d if o["type"].endswith(":Port") and props(o).get("node.id") == nid and props(o).get("port.direction") == way and props(o).get("audio.channel") == ch][0]
        for ch in ("FL", "FR"):
            user(f"pw-link {port(me, 'out', ch)} {port(n['id'], 'in', ch)}")
        return True

    until(link, 10, f"{name} linked")


def default_sink(n: dict) -> None:
    want = str(props(n)["node.name"])
    user(f"wpctl set-default {n['id']}")

    def is_it():
        if [m["value"]["name"] for o in dump() if (o.get("props") or {}).get("metadata.name") == "default" for m in o["metadata"] if m["key"] == "default.audio.sink"] == [want]:
            return True
        # wireplumber can't make a name with quotes the default; another could.
        value = shlex.quote(json.dumps({"name": want}))
        user(f"pw-metadata 0 default.audio.sink {value} Spa:String:JSON")

    until(is_it, 10, f"{want} the default")


def sink(name: str) -> dict:
    n = make(name, "Audio/Sink")
    play(SPEAKERS, n)
    default_sink(n)
    return n


def notes() -> str:
    return quiet("cat /tmp/notes.log")


def clear_notes() -> None:
    sh(": > /tmp/notes.log")


def clean() -> None:
    """whatever a scenario left."""
    machine.execute("pkill -CONT -u tester pipewire")
    for cmd in (f"systemctl --user -M tester@ kill -s KILL {UNIT}", "pkill -KILL -u tester wf-recorder", "pkill -u tester slurp", f"umount {SHOTS}", "find /run/user/1000 -maxdepth 1 -name fill -delete"):
        machine.execute(cmd)
    until(lambda: read()["status"] == "ready" and state()["phase"] == "off" and not read()["pending"], 60, "clean")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        try:
            result, note = "PASS", fn() or ""
        except Exception as e:  # noqa: BLE001
            result, note = "FAIL", f"{type(e).__name__}: {e}"
        machine.log(f"=== {result} {note}")
        results.append((result, title, str(note)))
        try:
            clean()
        except Exception as e:  # noqa: BLE001
            results.append(("FAIL", f"after: {title}", str(e)))
        return fn

    return wrap


def qs_pid() -> int:
    return int(sh("systemctl --user -M tester@ show -p MainPID --value quickshell.service").strip())


def ticks(seconds: int = 10) -> int:
    t = f"awk '{{print $14+$15}}' /proc/{qs_pid()}/stat"
    a, b = sh(f"{t}; sleep {seconds}; {t}").split()
    return int(b) - int(a)


def ipc_center() -> None:
    """makes the screen change."""
    user("qs ipc call control-center toggleControlCenter")
    time.sleep(1)
    user("qs ipc call control-center toggleControlCenter")
    time.sleep(1)


def shot(name: str) -> None:
    sh(f"as-user grim -o Virtual-1 /tmp/stills/{name}.png")
    machine.copy_from_machine(f"/tmp/stills/{name}.png")


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
sh("install -d /tmp/t; install -d -o tester /tmp/stills")
for f in ("tone.py", "tone-gen.py", "drag.py"):
    machine.copy_from_host(str(Path(HELPERS) / f), f"/tmp/t/{f}")
# the shell's own surfaces can't be photographed under the glass rule.
sh(": > /home/tester/.config/niri/glass.kdl")
until(lambda: read()["status"] == "ready", 60, "record ready")
until(lambda: user("wpctl status"), 30, "wireplumber")
sh("systemd-run --quiet --unit=notes -p User=tester -E XDG_RUNTIME_DIR=/run/user/1000 -E DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus "
   "-p StandardOutput=append:/tmp/notes.log -- /run/current-system/sw/bin/busctl --user monitor --json=short --match \"type='method_call',interface='org.freedesktop.Notifications',member='Notify'\"")
mic = make("mic", "Audio/Source/Virtual")
play(MIC, mic)
user(f"wpctl set-default {mic['id']}")
time.sleep(5)


# ---- the microphone


@scenario("control: the microphone's tone is loud where it is recorded")
def _():
    sh("as-user timeout 3 pw-cat --record --target mic /tmp/stills/mic.wav || true")
    got = json.loads(sh(f"python3 /tmp/t/tone.py /tmp/stills/mic.wav {SPEAKERS} {MIC}"))
    assert got[str(MIC)] > 0.05, got
    return got


@scenario("S1 a plain sink: the speakers, not the microphone")
def _():
    n = sink("speakers")
    start()
    assert state()["hears"] == "sound", (state(), unit_log())
    time.sleep(3)
    f = stop()
    h = hears(f, "plain sink")
    destroy(n)
    assert h["speakers"] > 0.05, h
    return f"{h} {probe(f)}"


@scenario("S12 a program links the microphone to the encoder: PipeWire refuses")
def _():
    n = sink("wired")
    start()
    pid = encoders()[0]
    d = dump()
    client = [o["id"] for o in d if o["type"].endswith(":Client") and str(props(o).get("pipewire.sec.pid")) == str(pid)][0]
    me = [o["id"] for o in d if o["type"].endswith(":Node") and props(o).get("client.id") == client][0]
    port = lambda nid, way: [o["id"] for o in d if o["type"].endswith(":Port") and props(o).get("node.id") == nid and props(o).get("port.direction") == way]
    tries = [machine.execute(f"as-user pw-link {a} {b} 2>&1") for a in port(mic["id"], "out") for b in port(me, "in")]
    time.sleep(3)
    f = stop()
    destroy(n)
    h = hears(f, "microphone linked by hand")
    assert len(tries) == 4 and all(code != 0 for code, _ in tries), tries
    assert h["speakers"] > 0.05, h
    return f"{tries[0][1].strip()}; {h}"


@scenario("S1 a sink named like the microphone's serial")
def _():
    n = sink(str(props(mic)["object.serial"]))
    start()
    time.sleep(3)
    f = stop()
    destroy(n)
    return f"{hears(f, 'numeric name')} {probe(f)}"


@scenario("S1 hostile names")
def _():
    out = []
    for name in ('speaker node.name = "mic', "mic$(touch /tmp/pwned)", "a\" } mic { \"b", "-o mic"):
        n = sink(name)
        start()
        time.sleep(2)
        f = stop()
        destroy(n)
        out.append(f"{name}: {hears(f, name)}")
        probe(f)
    assert not quiet("ls /tmp/pwned 2>/dev/null")
    return "; ".join(out)


@scenario("S1 a sink with the microphone's own name")
def _():
    n = make("mic", "Audio/Sink")
    play(SPEAKERS, n)
    default_sink(n)
    start()
    time.sleep(2)
    f = stop()
    destroy(n)
    h = hears(f, "same name")
    assert not h["track"], h
    return f"{h} {probe(f)}"


@scenario("S1 no sink")
def _():
    start()
    time.sleep(2)
    f = stop()
    return f"{hears(f, 'no sink')} {probe(f)}"


@scenario("S1 the sink goes away before the first sound")
def _():
    out = []
    for delay in (0.0, 0.1, 0.2, 0.3, 0.5):
        n = sink("leaving")
        r = invoke("setRecording", True)
        time.sleep(delay)
        destroy(n)
        assert settled(r)["phase"] == "applied", unit_log()
        time.sleep(1.5)
        f = stop()
        out.append(f"{delay}: {hears(f, f'removed after {delay} s')} {probe(f)['frames']}")
    return "; ".join(out)


@scenario("S1 the default changes, the sink goes and the stream is pointed at the microphone mid-recording")
def _():
    a = sink("first")
    b = make("second", "Audio/Sink")
    start()
    time.sleep(1)
    default_sink(b)
    pid = encoders()[0]
    d = dump()
    client = [o["id"] for o in d if o["type"].endswith(":Client") and str(props(o).get("pipewire.sec.pid")) == str(pid)][0]
    me = [o["id"] for o in d if o["type"].endswith(":Node") and props(o).get("client.id") == client][0]
    user(f"pw-metadata {me} target.object {props(mic)['object.serial']} Spa:Id")
    user(f"pw-metadata {me} target.node {mic['id']} Spa:Id")
    time.sleep(2)
    destroy(a)
    time.sleep(1)
    destroy(b)
    time.sleep(2)
    f = stop()
    h = hears(f, "changes mid-recording")
    p = probe(f)
    assert h["speakers"] > 0.05 and p["seconds"] > 5, (h, p)
    return f"{h} {p}"


# ---- starting, stopping, failing


@scenario("S2 no sound ever comes: silent video, soon")
def _():
    out = []
    for delay in (0, 0.15, 0.3):
        n = sink("stuck")
        r = invoke("setRecording", True) if delay else None
        time.sleep(delay)
        sh("pkill -STOP -u tester -x pipewire")
        r = r or invoke("setRecording", True)
        t = time.time()
        s = settled(r)
        took = round(time.time() - t, 1)
        time.sleep(1)
        assert s["phase"] == "applied", (s, unit_log())
        f = stop()
        sh("pkill -CONT -u tester -x pipewire")
        p = probe(f)
        out.append(f"{delay}: {took} s, {p}")
        hears(f, f"stuck after {delay} s")
        destroy(n)
    return "; ".join(out)


@scenario("a still screen: starts and stops at once, and the file is as long as it was")
def _():
    invoke("setSound", False)
    until(lambda: not state()["sound"], 5, "sound off")
    t = time.time()
    start()
    a = round(time.time() - t, 1)
    time.sleep(6)
    t = time.time()
    p = probe(stop())
    invoke("setSound", True)
    until(lambda: state()["sound"], 5, "sound on")
    assert 5 < p["seconds"] < 9, p
    return f"started in {a} s, stopped and checked in {round(time.time() - t, 1)} s, {p}"


@scenario("S3 a full disk at the start: no encoder left, nothing saved")
def _():
    sh(f"mount -t tmpfs -o size=64k,uid=1000 tmpfs {SHOTS}; dd if=/dev/zero of={SHOTS}/fill bs=1k 2>/dev/null || true")
    clear_notes()
    last = state()["last"]
    s = settled(invoke("setRecording", True))
    if s["phase"] == "applied":
        time.sleep(2)
        invoke("setRecording", False)
    until(lambda: state()["phase"] == "off" and not read()["pending"], 30, "off")
    time.sleep(1)
    assert not encoders() and unit("ActiveState") != "active", encoders()
    assert "Recording saved" not in notes() and state()["last"] in ("", last), (notes(), state())
    assert "Recording failed" in notes() or "doesn't play" in notes(), notes()
    return s


@scenario("S3 a full runtime directory: what records can be seen and stopped")
def _():
    sh("dd if=/dev/zero of=/run/user/1000/fill bs=1M 2>/dev/null || true")
    s = settled(invoke("setRecording", True))
    if s["phase"] == "applied":
        assert state()["phase"] == "on" and len(encoders()) == 1, state()
        s2 = settled(invoke("setRecording", False))
        assert s2["phase"] == "applied", s2
    assert not encoders(), encoders()
    return s


@scenario("S3 the disk fills up while recording: it ends, and says so")
def _():
    sh(f"mount -t tmpfs -o size=300k,uid=1000 tmpfs {SHOTS}")
    clear_notes()
    start()
    sh(f"dd if=/dev/zero of={SHOTS}/fill bs=1k 2>/dev/null || true")
    n = sink("noisy")
    for i in range(30):
        ipc_center()
        if state()["phase"] != "on":
            break
        time.sleep(1)
    if state()["phase"] == "on":
        invoke("setRecording", False)
    until(lambda: state()["phase"] == "off" and not read()["pending"], 30, "off")
    time.sleep(1)
    destroy(n)
    assert not encoders()
    assert "Recording saved" not in notes(), notes()
    return state()["broke"] or read()["failure"]


@scenario("S4 a killed encoder: off, never saved, and announced")
def _():
    clear_notes()
    start()
    time.sleep(1)
    sh(f"kill -KILL {encoders()[0]}")
    until(lambda: state()["phase"] == "off", 15, "off")
    until(lambda: "doesn't play" in notes(), 10, "the notice")
    s = state()
    assert s["broke"] == "broken" and s["last"] == "" and "Recording saved" not in notes(), (s, notes())
    return s["broke"]


@scenario("S4 the whole unit killed: off and announced")
def _():
    clear_notes()
    start()
    time.sleep(1)
    sh(f"systemctl --user -M tester@ kill -s KILL {UNIT}")
    until(lambda: state()["phase"] == "off" and state()["broke"] == "broken", 15, "off, broken")
    until(lambda: "doesn't play" in notes(), 10, "the notice")
    assert not encoders()


@scenario("S4 the encoder dies as it is stopped, and a file cut short: a failure, not a saved file")
def _():
    clear_notes()
    start()
    time.sleep(1)
    f = [x for x in files() if state()["file"] in x][0]
    # it finishes, but the file loses its end before anyone looks at it.
    sh(f"kill -STOP {encoders()[0]}")
    r = invoke("setRecording", False)
    time.sleep(0.5)
    assert state()["phase"] == "stopping" and state()["on"], state()
    sh(f"kill -KILL {encoders()[0]}")
    s = settled(r)
    assert s["phase"] == "failed" or state()["last"] == "", (s, state())
    time.sleep(1)
    assert "Recording saved" not in notes() and "Recording failed" in notes(), notes()
    return f"{s} {quiet(f'stat -c %s {shlex.quote(f)}')} bytes"


KEYBIND = "systemd-run --quiet --collect --unit=keybind-{n} -p User=tester -E HOME=/home/tester -E XDG_RUNTIME_DIR=/run/user/1000 -E WAYLAND_DISPLAY=$(cd /run/user/1000; ls wayland-[0-9] | head -1) -E NIRI_SOCKET=$(ls /run/user/1000/niri.*.sock | head -1) -E PATH=/run/current-system/sw/bin -- cleanshot-niri record"
presses = 0


def keybind() -> None:
    global presses
    presses += 1
    sh(KEYBIND.format(n=presses))


def keybind_area() -> None:
    keybind()
    until(lambda: quiet("pgrep -u tester slurp"), 10, "slurp")
    sh("python3 /tmp/t/drag.py")


@scenario("S5 the keybind's area is on in the tile, and the keybind stops it")
def _():
    clear_notes()
    keybind_area()
    s = until(lambda: state()["on"] and state(), 15, "on")
    assert s["picture"] == "Part of the screen" and s["hears"] == "silent", s
    until(lambda: "Recording started" in notes(), 5, "the keybind's own notice")
    time.sleep(2)
    keybind()
    until(lambda: state()["phase"] == "off", 15, "off")
    until(lambda: "Recording saved" in notes(), 10, "saved")
    assert not encoders()
    p = probe(f"{SHOTS}/{state()['last']}")
    assert p["size"][0] < 600 and not p["sound"], p
    return p


@scenario("S5 the keybind stops the tile's recording, the tile the keybind's")
def _():
    start()
    keybind()
    until(lambda: state()["phase"] == "off", 15, "off")
    a = probe(f"{SHOTS}/{state()['last']}")
    keybind_area()
    until(lambda: state()["on"], 15, "on")
    time.sleep(1)
    return a, probe(stop())


@scenario("S5 many starts at once: one encoder, one file")
def _():
    before = files()
    sh("for i in 1 2 3 4 5; do as-user cleanshot-niri record-output Virtual-1 --sound >/dev/null 2>&1 & done; wait")
    until(lambda: state()["phase"] == "on", 15, "on")
    assert len(encoders()) == 1, encoders()
    assert len(files() - before) == 1, files() - before
    time.sleep(1)
    return probe(stop())


@scenario("S5 the tile and the keybind at once: one encoder")
def _():
    before = files()
    keybind()
    until(lambda: quiet("pgrep -u tester slurp"), 10, "slurp")
    sh("python3 /tmp/t/drag.py & sleep 1.5; for i in 1 2 3; do as-user cleanshot-niri record-output Virtual-1 >/dev/null 2>&1 & sleep 0.1; done; wait")
    until(lambda: state()["phase"] == "on", 15, "on")
    time.sleep(1)
    assert len(encoders()) == 1 and len(files() - before) == 1, (encoders(), files() - before)
    return state()["picture"], probe(stop())


@scenario("S6 a stop touches no process it didn't start")
def _():
    # what a reused pid looked like: a live process of that name in the old files.
    sh("cp $(readlink -f $(which bash)) /tmp/wf-recorder-x; install -d -o tester /home/tester/.local/state/cleanshot-niri")
    sh("systemd-run --quiet --unit=victim -p User=tester -- /tmp/wf-recorder-x -c '/run/current-system/sw/bin/sleep 600; :'")
    pid = sh("systemctl show victim -P MainPID").strip()
    sh(f"cd /home/tester/.local/state/cleanshot-niri; printf {pid} > recording.pid; printf /tmp/x.mp4 > recording.path; chown tester recording.*")
    machine.execute("as-user cleanshot-niri record-stop")
    keybind()
    time.sleep(2)
    machine.execute("pkill -u tester slurp")
    assert sh("systemctl is-active victim").strip() == "active"
    assert state()["phase"] == "off"
    start()
    stop()
    assert sh("systemctl is-active victim").strip() == "active"


@scenario("S7 S10 the shell restarts mid-recording: same encoder, never shown as off")
def _():
    start()
    pid = encoders()
    sh("systemctl --user -M tester@ restart quickshell.service")
    seen = []
    end = time.time() + 30
    while time.time() < end:
        code, text = machine.execute("as-user qs ipc call controls read record")
        try:
            r = json.loads(text)
        except ValueError:
            continue
        seen.append(r["status"] if r["status"] != "ready" else r["state"]["phase"])
        if seen[-1] == "on":
            break
    assert seen[-1] == "on" and "off" not in seen, seen
    assert encoders() == pid, (pid, encoders())
    time.sleep(1)
    return sorted(set(seen)), probe(stop())


@scenario("S7 systemd doesn't answer: unknown, not off")
def _():
    code, text = machine.execute("as-user env XDG_RUNTIME_DIR=/tmp/stills DBUS_SESSION_BUS_ADDRESS=unix:path=/nowhere cleanshot-niri record-state 2>&1")
    assert code != 0 and "phase" not in text, (code, text)


@scenario("S7 a start shows as starting")
def _():
    # sound that never comes makes it slow enough to see.
    sh("pkill -STOP -u tester -x pipewire")
    r = invoke("setRecording", True)
    s = state()
    assert s["phase"] == "starting" and not s["on"], s
    sh("pkill -CONT -u tester -x pipewire")
    settled(r)
    stop()


@scenario("S8 the focused output is recorded, and named")
def _():
    sh(f"echo 1 > {VKMS}/c2/status")
    try:
        until(lambda: "Virtual-2" in user("niri msg --json outputs"), 10, "Virtual-2")
        time.sleep(3)
        sizes = {}
        for name in ("Virtual-1", "Virtual-2"):
            user(f"niri msg action focus-monitor {name}")
            until(lambda: state()["output"] == name, 5, f"{name} focused")
            start()
            pic = state()["picture"]
            # what is focused later doesn't matter.
            user("niri msg action focus-monitor Virtual-1")
            time.sleep(1)
            assert state()["picture"] == pic
            sizes[name] = (pic, probe(stop())["size"])
        assert sizes["Virtual-1"][1] == (1920, 1200) and sizes["Virtual-2"][1] == (1280, 1024), sizes
        return sizes
    finally:
        sh(f"echo 2 > {VKMS}/c2/status")
        time.sleep(3)


@scenario("S9 a stop during a start wins, at any moment")
def _():
    before = files()
    out = []
    for delay in (0, 0.02, 0.05, 0.1, 0.2, 0.4, 0.7, 1.0):
        n = sink("s9") if delay in (0.2, 0.7) else None
        a = invoke("setRecording", True)
        time.sleep(delay)
        b = invoke("setRecording", False)
        s = settled(b)
        assert s["phase"] == "applied", (delay, s, unit_log())
        time.sleep(1)
        assert not encoders() and state()["phase"] == "off", (delay, encoders(), state())
        assert unit("ActiveState") == "inactive", unit("ActiveState")
        out.append(f"{delay}: start {status(a)['phase']}/{status(a).get('reason')}")
        if n:
            destroy(n)
    for f in files() - before:
        probe(f)
    return "; ".join(out) + f"; {len(files() - before)} files, all play"


@scenario("S9 the tile's press during a start stops it")
def _():
    sh("pkill -STOP -u tester -x pipewire")
    invoke("setRecording", True)
    r = json.loads(ipc("invoke", "record", "stopRecording", "null"))
    s = settled(r["accepted"])
    sh("pkill -CONT -u tester -x pipewire")
    assert s["phase"] == "applied" and not encoders(), s


# ---- what the shell costs, and how it looks


@scenario("idle: nothing off, nothing on")
def _():
    time.sleep(5)
    off = ticks()
    start()
    time.sleep(3)
    on = ticks()
    stop()
    assert off <= 1 and on <= 1, (off, on)
    return f"{off} ticks/10 s off, {on} on; fluid active {user('qs ipc call fluid active').strip()}"


@scenario("stills")
def _():
    until(lambda: user("qs ipc call control-center toggleControlCenter") is not None, 5, "open")
    time.sleep(2)
    shot("tile-off")
    start()
    time.sleep(1)
    shot("tile-on")
    ipc("detail", "record")
    time.sleep(2)
    shot("card-on")
    stop()
    time.sleep(1)
    shot("card-off")
    start()
    sh(f"kill -KILL {encoders()[0]}")
    until(lambda: state()["broke"] == "broken", 15, "broken")
    time.sleep(1)
    shot("card-broken")


log = quiet("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service")
# not record's: the launcher's closed window when a display is unplugged, the
# volume osd when the last sink goes.
bad = [line for line in log.splitlines() if "launcher/Launcher.qml" not in line and "overlays/OsdVolume.qml" not in line and any(k in line for k in ("Failed to load", "is not a type", "Binding loop", "ReferenceError", "TypeError"))]
results.append(("FAIL" if bad else "PASS", "the shell's log", "; ".join(bad[:5]) or f"Configuration Loaded x{log.count('Configuration Loaded')}"))
report = "\n".join(f"{r}  {t}\n      {n}" for r, t, n in results) + "\n\nwhat each file holds:\n" + "\n".join(heard) + "\n"
(OUT / "results.txt").write_text(report)
(OUT / "quickshell.log").write_text(log)
(OUT / "unit.log").write_text(quiet(f"journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT={UNIT}"))
print(report)
failed = [t for r, t, _ in results if r == "FAIL"]
assert not (STRICT and failed), failed
