# auto-rotate and auto-brightness on real niri (vkms), the real monitor-sensor
# and brightnessctl, a sensor daemon the test drives (./proxy.py) and a file for
# a backlight. machine and helpers' setup: ../displays-vm/test.nix. any FAIL
# fails the build, after every scenario has run.
import json
import os
import re
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
VKMS = "/sys/kernel/config/vkms/qs/connectors"
SAVED = "/home/tester/.local/state/quickshell/controls.json"
LEVEL = "/sys/class/backlight/test_bl/brightness"
B, E1 = "Virtual-1", "Virtual-2"
results: list[tuple[str, str, str]] = []
now = {"orientation": "normal", "tilt": "vertical", "lux": 100.0}


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def ipc(*args: str) -> str:
    return sh("as-user qs ipc call controls " + " ".join(f"'{a}'" for a in args)).strip()


def state(id: str) -> dict:
    r = json.loads(ipc("read", id))
    assert r["status"] == "ready", r
    return r["state"]


def auto() -> dict:
    return state("display")["auto"]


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


def invoke(id: str, op: str, value, phase: str = "applied") -> dict:
    r = json.loads(ipc("invoke", id, op, json.dumps(value)))
    assert "accepted" in r, r

    def done():
        s = json.loads(ipc("status", r["accepted"]))
        return s if s.get("phase") != "pending" else None

    s = until(done, 30, f"{r} settled")
    assert s["phase"] == phase, (s, ipc("read", id))
    return s


def sense(**to) -> None:
    now.update(to)
    sh(f"busctl call net.hadess.SensorProxy /net/hadess/SensorProxy org.test.Sensors Set ssd '{now['orientation']}' '{now['tilt']}' {now['lux']}")


def claims() -> str:
    return sh("busctl call net.hadess.SensorProxy /net/hadess/SensorProxy org.test.Sensors Claims")


def recorder(on: bool) -> None:
    """the unit `cleanshot-niri record-state` asks about, without an encoder; a real recording: ../record-vm."""
    user = "XDG_RUNTIME_DIR=/run/user/1000 "
    do = "systemd-run --user --unit=screen-recording sleep infinity" if on else "systemctl --user stop screen-recording"
    sh(f"runuser -u tester -- env {user}{do}")
    sh("runuser -u tester -- touch /run/user/1000/cleanshot-niri/changed")


def monitors() -> list[str]:
    return [l for l in machine.execute("pgrep -af '^monitor-sensor'")[1].splitlines() if l]


def outputs() -> dict:
    return json.loads(sh("as-user niri msg --json outputs"))


def turned(name: str = B) -> str | None:
    o = outputs().get(name)
    return o["logical"]["transform"] if o and o["logical"] else None


def level() -> int:
    # not a real sysfs: a write empties the file first.
    return until(lambda: round(int(sh(f"cat {LEVEL}")) / 10), 2, "a level")


def writes() -> str:
    return sh(f"stat -c %y {LEVEL}")


def resting() -> int:
    """the level once it has stopped moving."""
    last, since = level(), time.time()
    while time.time() - since < 5:
        time.sleep(0.3)
        if level() != last:
            last, since = level(), time.time()
    return last


def saved() -> dict:
    return json.loads(sh(f"cat {SAVED}"))


def qs_pid() -> int:
    return int(sh("systemctl --user -M tester@ show -p MainPID --value quickshell.service").strip())


def qs_log() -> str:
    return sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=quickshell.service || true")


def ready() -> None:
    until(lambda: state("rotate") is not None and auto() is not None, 60, "ready")


def restart() -> None:
    sh("systemctl --user -M tester@ restart quickshell.service")
    time.sleep(2)
    ready()


def ticks(seconds: int = 10) -> int:
    t = f"awk '{{print $14+$15}}' /proc/{qs_pid()}/stat"
    a, b = sh(f"{t}; sleep {seconds}; {t}").split()
    return int(b) - int(a)


def shot(name: str) -> None:
    sh(f"as-user grim -o {B} /tmp/stills/{name}.png")
    machine.copy_from_machine(f"/tmp/stills/{name}.png")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        try:
            status, note = "PASS", fn() or ""
        except Exception as e:  # noqa: BLE001
            status, note = "FAIL", f"{type(e).__name__}: {e}"
        machine.log(f"=== {status} {note}")
        results.append((status, title, note))
        return fn

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
ready()
sh("install -d -o tester /tmp/stills")
sh(": > /home/tester/.config/niri/glass.kdl")
time.sleep(5)


@scenario("off at first: no process, nothing claimed, no writes, no work")
def _():
    assert state("rotate")["on"] is False and auto()["on"] is False
    assert monitors() == [] and "accel=0 light=0" in claims(), (monitors(), claims())
    w = writes()
    sense(orientation="left-up", lux=5000.0)
    t = ticks()
    assert t <= 1 and writes() == w and turned() == "Normal", (t, turned())
    sense(orientation="normal", lux=100.0)
    return f"{t} ticks/10 s"


@scenario("auto-rotate: the built-in follows each edge, no keep prompt; one process, only the accelerometer")
def _():
    invoke("rotate", "setEnabled", True)
    assert len(monitors()) == 1 and "--accel" in monitors()[0] and "--light" not in monitors()[0], monitors()
    assert "accel=1 light=0" in claims(), claims()
    took = {}
    for way, want in (("left-up", "90"), ("bottom-up", "180"), ("right-up", "270"), ("normal", "Normal")):
        sense(orientation=way)
        t0 = time.time()
        until(lambda: turned() == want, 6, f"{way} -> {want}")
        took[way] = round(time.time() - t0, 1)
    pending = machine.execute("cat /run/user/1000/quickshell-displays-pending.json 2>/dev/null")[1].strip()
    assert pending in ("", "null"), pending
    # past the prompt's 15 s: nothing goes back.
    sense(orientation="left-up")
    until(lambda: turned() == "90", 6, "90")
    time.sleep(17)
    assert turned() == "90", turned()
    t = ticks()
    assert t <= 1, f"{t} ticks/10 s on and still"
    return f"{took}, {t} ticks/10 s on"


@scenario("a wobble, and lying flat, turn nothing")
def _():
    for i in range(10):
        sense(orientation="normal" if i % 2 else "right-up")
        time.sleep(0.15)
    sense(orientation="left-up")
    time.sleep(1.5)
    assert turned() == "90", turned()
    sense(orientation="bottom-up", tilt="face-up")
    time.sleep(2)
    assert turned() == "90", turned()
    sense(orientation="normal", tilt="vertical")
    until(lambda: turned() == "Normal", 6, "upright again")


@scenario("a fullscreen window holds it; it catches up after")
def _():
    machine.succeed("as-user bash -c 'EDGE_TITLE=window nohup quickshell -p /etc/window.qml >/dev/null 2>&1 &' >/dev/null 2>&1")
    until(lambda: json.loads(sh("as-user niri msg --json windows")), 20, "a window")
    sh("as-user niri msg action fullscreen-window")
    until(lambda: state("rotate")["paused"], 5, "paused")
    paused = state("rotate")["paused"]
    sense(orientation="left-up")
    time.sleep(3)
    assert turned() == "Normal", turned()
    sh("as-user niri msg action fullscreen-window")
    until(lambda: turned() == "90", 6, "turned after")
    sh("as-user niri msg action close-window")
    sense(orientation="normal")
    until(lambda: turned() == "Normal", 6, "normal")
    return paused


@scenario("a fullscreen window closes while the device lies flat: no turn until it's upright again")
def _():
    machine.succeed("as-user bash -c 'EDGE_TITLE=window nohup quickshell -p /etc/window.qml >/dev/null 2>&1 &' >/dev/null 2>&1")
    until(lambda: json.loads(sh("as-user niri msg --json windows")), 20, "a window")
    sh("as-user niri msg action fullscreen-window")
    until(lambda: state("rotate")["paused"], 5, "paused")
    sense(orientation="left-up")
    time.sleep(2)
    sense(tilt="face-up")
    time.sleep(1)
    sh("as-user niri msg action fullscreen-window")
    sh("as-user niri msg action close-window")
    until(lambda: not state("rotate")["paused"], 5, "not paused")
    time.sleep(3)
    assert turned() == "Normal", turned()
    sense(tilt="vertical")
    until(lambda: turned() == "90", 6, "turned once upright")
    sense(orientation="normal")
    until(lambda: turned() == "Normal", 6, "normal")


@scenario("a recording holds it; saved, it turns")
def _():
    recorder(True)
    paused = until(lambda: state("rotate")["paused"], 5, "paused")
    sense(orientation="left-up")
    time.sleep(3)
    assert turned() == "Normal", turned()
    recorder(False)
    until(lambda: turned() == "90", 6, "turned after")
    sense(orientation="normal")
    until(lambda: turned() == "Normal", 6, "normal")
    return paused


@scenario("an external connected: only the built-in turns, the external moves beside it")
def _():
    sh(f"echo 1 > {VKMS}/c2/status")
    until(lambda: turned(E1), 15, "external on")
    time.sleep(5)
    sense(orientation="right-up")
    until(lambda: turned() == "270", 6, "270")
    assert turned(E1) == "Normal", outputs()
    until(lambda: outputs()[E1]["logical"]["x"] == outputs()[B]["logical"]["width"], 6, "side by side")
    sense(orientation="normal")
    until(lambda: turned() == "Normal", 6, "normal")


@scenario("the built-in off: no turn, no brightness, both say paused; on again, both catch up")
def _():
    invoke("display", "setAuto", True)
    resting()
    sh(f"as-user niri msg output {B} off")
    until(lambda: state("rotate")["paused"] and auto()["paused"], 10, "paused")
    w = writes()
    sense(orientation="left-up", lux=4000.0)
    time.sleep(5)
    assert writes() == w and turned() is None, (writes(), w, turned())
    sh(f"as-user niri msg output {B} on")
    until(lambda: turned() == "90", 15, "turned")
    until(lambda: level() > 70, 15, "brighter")
    sense(orientation="normal", lux=100.0)
    sh(f"echo 2 > {VKMS}/c2/status")
    until(lambda: turned() == "Normal", 10, "normal")
    invoke("display", "setAuto", False)


@scenario("auto-brightness: one process for both; steps to the curve; steady light writes nothing")
def _():
    sh(f"echo 700 > {LEVEL}")
    sense(lux=10.0)
    invoke("display", "setAuto", True)
    assert len(monitors()) == 1 and "--accel --light" in monitors()[0], monitors()
    assert "accel=1 light=1" in claims(), claims()
    until(lambda: level() == 20, 15, "the curve's 20%")
    seen = []
    sense(lux=1000.0)
    end = time.time() + 12
    while time.time() < end:
        seen.append(level())
        time.sleep(0.1)
    assert seen[-1] == 68, seen
    assert all(a <= b for a, b in zip(seen, seen[1:])), seen
    time.sleep(1)
    w = writes()
    for i in range(30):
        sense(lux=1000.0 + 15 * (i % 3))
        time.sleep(0.2)
    # a passing shadow.
    sense(lux=5.0)
    time.sleep(1)
    sense(lux=1000.0)
    time.sleep(4)
    # and a flash.
    sense(lux=15000.0)
    time.sleep(1)
    sense(lux=1000.0)
    time.sleep(4)
    assert writes() == w
    t = ticks()
    assert t <= 1, f"{t} ticks/10 s on"
    return f"{t} ticks/10 s on"


@scenario("the slider sets the offset, and keys too; other light keeps it")
def _():
    invoke("display", "setBrightness", 50)
    assert resting() == 50 and auto()["offset"] == -18, (level(), auto())
    sense(lux=10.0)
    until(lambda: level() == 3, 20, "20 - 18, on the floor")
    sh("as-user brightnessctl set 30%")
    assert resting() == 30 and auto()["offset"] == 10, (level(), auto())
    until(lambda: saved()["display"] == {"auto": True, "offset": 10}, 5, "saved")
    # in the middle of a ramp.
    sense(lux=5000.0)
    time.sleep(3)
    mid = level()
    invoke("display", "setBrightness", 40)
    assert resting() == 40, level()
    # keys in the middle of one, to a level it has passed.
    sense(lux=10.0)
    until(lambda: level() <= 20, 20, "under 20")
    resting()
    was = level()
    sense(lux=5000.0)
    until(lambda: level() >= was + 12, 20, "on the way")
    sh(f"as-user brightnessctl set {was + 6}%")
    assert abs(resting() - was - 6) <= 1, (was, level())
    invoke("display", "setBrightness", 40)
    return f"mid-ramp at {mid}"


@scenario("turned on, or the built-in back on: the sensor's first 0 lux, and a flash, write nothing")
def _():
    # 40% is what 5000 lux asks for by now.
    assert resting() == 40, level()
    w = writes()
    invoke("display", "setAuto", False)
    until(lambda: "light=0" in claims(), 5, "let go")
    invoke("display", "setAuto", True)
    time.sleep(6)
    assert writes() == w and auto()["on"], (writes(), w, level())
    # the only one would be put back on at once.
    sh(f"echo 1 > {VKMS}/c2/status")
    until(lambda: turned(E1), 15, "external on")
    time.sleep(5)
    sh(f"as-user niri msg output {B} off")
    until(lambda: auto()["paused"], 10, "paused")
    sh(f"as-user niri msg output {B} on")
    until(lambda: not auto()["paused"], 10, "back")
    sense(lux=0.0)
    time.sleep(1)
    sense(lux=5000.0)
    time.sleep(5)
    assert writes() == w, (writes(), w, level())
    sh(f"echo 2 > {VKMS}/c2/status")
    until(lambda: not turned(E1), 10, "external gone")


@scenario("a brightness key in the middle of a ramp, a point at a time: it stops there")
def _():
    sense(lux=10.0)
    until(lambda: level() <= 20, 20, "under 20")
    low = resting()
    sense(lux=5000.0)
    until(lambda: level() >= low + 6, 20, "on the way")
    before = level()
    # up to three: one within a point of a step being written can't be told from it.
    sh("as-user sh -c 'for i in 1 2 3; do brightnessctl -q set 1%-; sleep 0.25; done'")
    here = resting()
    assert here < 35, (low, before, here)
    invoke("display", "setBrightness", 40)
    return f"{low} -> {before}, stopped at {here}; the light asked for 40"


@scenario("a service restart keeps both on")
def _():
    restart()
    until(lambda: state("rotate")["on"] and auto()["on"], 20, "both on")
    assert len(monitors()) == 1, monitors()
    sense(orientation="left-up")
    until(lambda: turned() == "90", 6, "still turns")
    assert resting() == 40, level()


@scenario("an orientation picked by hand: off, saved, says so; brightness goes on")
def _():
    invoke("displays", "setTransform", {"output": "builtin", "transform": "180"})
    s = until(lambda: (lambda x: x if not x["on"] else None)(state("rotate")), 5, "off")
    until(lambda: saved()["rotate"] == {"on": False}, 5, "saved off")
    until(lambda: len(monitors()) == 1 and "--accel" not in monitors()[0], 5, "only the light sensor")
    ipc("detail", "displays")
    time.sleep(2)
    # the keep prompt is a manual change's own; unanswered, it goes back, and stays off.
    until(lambda: turned() == "90", 25, "the prompt's undo")
    assert state("rotate")["on"] is False and auto()["on"] is True
    sh("as-user qs ipc call control-center close")
    return s["note"]


@scenario("the daemon restarts: both stay on. it dies: both off with the reason, no process, and they come back on")
def _():
    invoke("rotate", "setEnabled", True)
    until(lambda: turned() == "90", 6, "90")
    sh("systemctl restart sensor-proxy")
    until(lambda: "accel=1 light=1" in claims(), 10, "claimed again")
    sense()
    until(lambda: state("rotate")["on"] and auto()["on"], 5, "on")
    sh("systemctl stop sensor-proxy")
    until(lambda: not state("rotate")["busy"] and not state("rotate")["on"] and not auto()["on"] and not auto()["busy"], 15, "both off")
    notes = (state("rotate")["note"], auto()["note"])
    assert notes == ("The sensor service stopped",) * 2, notes
    until(lambda: monitors() == [], 3, "no process")
    f = invoke("rotate", "setEnabled", True, "failed")
    assert f["reason"] == "driver", f
    sh("systemctl start sensor-proxy")
    sense()
    invoke("rotate", "setEnabled", True)
    invoke("display", "setAuto", True)
    until(lambda: turned() == "90", 6, "turns again")
    return notes[0]


@scenario("the daemon goes in the middle of a ramp: the level stays where it is")
def _():
    invoke("display", "setBrightness", 20)
    sense(lux=0.0)
    resting()
    low = level()
    sense(lux=15000.0)
    until(lambda: level() >= low + 5, 20, "on the way")
    sh("systemctl stop sensor-proxy")
    time.sleep(0.5)
    here, w = level(), writes()
    assert here < 90, here
    until(lambda: not auto()["on"] and not auto()["busy"], 15, "off")
    assert writes() == w and level() == here, (here, level())
    assert auto()["note"] == "The sensor service stopped", auto()
    sh("systemctl start sensor-proxy")
    now["lux"] = 100.0
    sense()
    invoke("rotate", "setEnabled", True)
    invoke("display", "setAuto", True)
    until(lambda: turned() == "90", 6, "90")
    return f"{low} -> {here}"


@scenario("a killed monitor-sensor is started again; a killed shell leaves none behind")
def _():
    old = monitors()[0].split()[0]
    sh(f"kill -9 {old}")
    until(lambda: monitors() and monitors()[0].split()[0] != old, 10, "a new one")
    until(lambda: state("rotate")["on"] and auto()["on"], 10, "on")
    sh(f"kill -9 {qs_pid()}")
    time.sleep(1)
    assert len(monitors()) <= 1, monitors()
    until(lambda: state("rotate")["on"] and auto()["on"], 60, "on in the next shell")
    assert len(monitors()) == 1, monitors()


@scenario("off: no process, nothing claimed; a restart leaves both off")
def _():
    sense(orientation="normal")
    until(lambda: turned() == "Normal", 6, "normal")
    invoke("rotate", "setEnabled", False)
    invoke("display", "setAuto", False)
    until(lambda: monitors() == [] and "accel=0 light=0" in claims(), 5, "let go")
    restart()
    time.sleep(2)
    assert not state("rotate")["on"] and not auto()["on"] and monitors() == []


@scenario("no daemon at start: rotate unavailable, brightness without a switch")
def _():
    sh("systemctl stop sensor-proxy")
    sh("systemctl --user -M tester@ restart quickshell.service")
    r = until(lambda: (lambda x: x if x["status"] == "unavailable" else None)(json.loads(ipc("read", "rotate"))), 30, "unavailable")
    until(lambda: state("display")["auto"] is None, 10, "no switch")
    sh("systemctl start sensor-proxy")
    # the panel opening asks again.
    sh("as-user qs ipc call control-center open")
    ready()
    return r["reason"]


@scenario("stills")
def _():
    time.sleep(2)
    shot("tile-off")
    invoke("rotate", "setEnabled", True)
    invoke("display", "setAuto", True)
    resting()
    shot("tile-on")
    ipc("detail", "rotate")
    time.sleep(3)
    shot("rotate-detail")
    ipc("detail", "displays")
    time.sleep(3)
    shot("displays-list")
    ipc("detail", f"displays:{B}")
    time.sleep(3)
    shot("built-in-page")
    sense(orientation="left-up")
    until(lambda: turned() == "90", 6, "90")
    time.sleep(3)
    shot("portrait")
    invoke("rotate", "setEnabled", False)
    invoke("display", "setAuto", False)


@scenario("clean log")
def _():
    bad = [l for l in qs_log().splitlines() if re.search(r"Failed to load|is not a type|Binding loop|ReferenceError|SensorsProvider|RotateProvider|DisplayProvider|TypeError", l) and "launcher/Launcher.qml" not in l]
    assert not bad, "\n".join(bad[:10])


(OUT / "quickshell.log").write_text(qs_log())
(OUT / "niri.log").write_text(sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=niri.service || true"))
report = "\n".join(f"{s} {t} — {n}" for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(report)
print(report)
if STRICT:
    assert all(s == "PASS" for s, _, _ in results), report
