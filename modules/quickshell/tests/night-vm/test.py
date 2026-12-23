# night shift on real niri (tty backend, vkms): what the shell says against the
# gamma ramp the kernel holds for each display (modetest, GAMMA_LUT). machine
# and helpers' setup: ../displays-vm/test.nix. any FAIL fails the build, after
# every scenario has run.
import json
import os
import re
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
VKMS = "/sys/kernel/config/vkms/qs/connectors"
SAVED = "/home/tester/.local/state/quickshell/controls.json"
B, E1 = "Virtual-1", "Virtual-2"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def ipc(*args: str) -> str:
    return sh("as-user qs ipc call controls " + " ".join(f"'{a}'" for a in args)).strip()


def read() -> dict:
    return json.loads(ipc("read", "night"))


def state() -> dict:
    return read()["state"]


def invoke(op: str, value) -> str:
    r = json.loads(ipc("invoke", "night", op, json.dumps(value)))
    assert "accepted" in r, r
    return r["accepted"]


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


def settled(request: str, timeout: float = 20) -> dict:
    def done():
        s = json.loads(ipc("status", request))
        return s if s.get("phase") != "pending" else None

    return until(done, timeout, f"{request} settled")


def set_to(op: str, value) -> None:
    s = settled(invoke(op, value))
    assert s["phase"] == "applied", (s, read())


PLANES = "modetest -M vkms -p 2>/dev/null"
OUTPUTS = "as-user niri msg --json outputs"


def ramps(text: str | None = None) -> list[tuple[int, int, int]]:
    """the brightest r, g, b of each lit crtc's GAMMA_LUT; full white without
    one. an unplugged display's crtc is dark and keeps its last ramp."""
    text = text or sh(PLANES)
    crtcs = text.split("CRTCs:")[1].split("Planes:")[0]
    out = []
    for crtc in re.split(r"\n(?=\d+\t)", crtcs)[1:]:
        if crtc.split()[1] == "0":
            continue
        block = re.split(r"\n\s+\d+ GAMMA_LUT:\n", crtc)[1]
        blob = re.split(r"\n\s+\d+ [A-Z_]+:\n", block)[0]
        data = "".join(re.findall(r"^\s+([0-9a-f]{2,32})$", blob, re.M))
        if not data:
            out.append((65535, 65535, 65535))
            continue
        last = bytes.fromhex(data)[-8:]
        out.append(tuple(int.from_bytes(last[i : i + 2], "little") for i in (0, 2, 4)))
    return out


def tinted() -> int:
    return sum(1 for r, g, b in ramps() if r > g + 2000 and g > b + 2000)


def lit(text: str | None = None) -> list[str]:
    return [name for name, o in json.loads(text or sh(OUTPUTS)).items() if o["current_mode"] is not None]


BUS = "rs.wl-gammarelay / rs.wl.gammarelay Temperature"


def relay_says() -> int:
    return int(sh(f"as-user busctl --user get-property {BUS}").split()[1])


def relays() -> list[int]:
    return [int(x) for x in machine.execute("pgrep -x wl-gammarelay-r")[1].split()]


def qs_pid() -> int:
    return int(sh("systemctl --user -M tester@ show -p MainPID --value quickshell.service").strip())


def saved() -> dict:
    return json.loads(sh(f"cat {SAVED}")).get("night", {})


def qs_log() -> str:
    return sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=quickshell.service || true")


def ready() -> None:
    until(lambda: read()["status"] == "ready", 60, "night ready")


def plug(on: bool) -> None:
    sh(f"echo {1 if on else 2} > {VKMS}/c2/status")


def all_off() -> None:
    until(lambda: tinted() == 0 and not relays(), 5, "no relay, own colors")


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


def shot(name: str) -> None:
    for o in json.loads(sh("as-user niri msg --json outputs")):
        if o == B:
            sh(f"as-user grim -o {o} /tmp/stills/{name}.png")
            machine.copy_from_machine(f"/tmp/stills/{name}.png")


def ticks(seconds: int = 10) -> int:
    pid = qs_pid()
    t = f"awk '{{print $14+$15}}' /proc/{pid}/stat"
    a, b = sh(f"{t}; sleep {seconds}; {t}").split()
    return int(b) - int(a)


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
ready()
sh("install -d -o tester /tmp/stills")
sh(": > /home/tester/.config/niri/glass.kdl")
time.sleep(5)


@scenario("off at first: no relay, the display's own colors")
def _():
    assert len(ramps()) >= 1, sh("modetest -M vkms -p")[:3000]
    assert not relays() and tinted() == 0, (relays(), ramps())
    assert state()["on"] is False and state()["warmth"] == 50, state()
    t = ticks()
    assert t <= 1, f"{t} ticks/10 s off"
    return f"{ramps()}, {t} ticks/10 s"


@scenario("on: the kernel holds a warm ramp")
def _():
    set_to("setEnabled", True)
    assert tinted() == 1, ramps()
    assert state()["on"] and state()["kelvin"] == 4600, state()
    assert len(relays()) == 1, relays()
    time.sleep(3)
    t = ticks()
    assert t <= 1, f"{t} ticks/10 s on"
    return f"{ramps()}, {t} ticks/10 s"


@scenario("warmth moves the ramp and is saved")
def _():
    before = ramps()
    set_to("setWarmth", 90)
    after = ramps()
    assert min(b for _, _, b in after) < min(b for _, _, b in before), (before, after)
    until(lambda: saved() == {"on": True, "warmth": 90}, 5, "saved")
    return f"{before} -> {after}"


@scenario("a display connected later is tinted too")
def _():
    plug(True)
    until(lambda: tinted() == 2, 10, "both tinted")
    until(lambda: state()["on"] and state()["missing"] == [], 10, "covers both")
    plug(False)
    time.sleep(3)
    assert state()["on"], state()
    return f"{ramps()}"


@scenario("the only display going off and on again stays tinted")
def _():
    assert len(ramps()) == 1, ramps()
    # nothing lit, by the kernel and by niri. looked at in the same breath: the
    # displays control turns the built-in back on by itself, half a second later.
    planes, outputs = sh(f"as-user niri msg output {B} off && sleep 0.1 && {PLANES} && echo ==== && {OUTPUTS}").split("====")
    assert ramps(planes) == [] and lit(outputs) == [], (ramps(planes), lit(outputs))
    sh(f"as-user niri msg output {B} on")
    until(lambda: lit() == [B] and tinted() == 1, 10, "tinted again")
    time.sleep(5)
    assert state()["on"] and tinted() >= 1, (state(), ramps())
    return f"{ramps()}"


@scenario("a reload keeps it on, with one relay")
def _():
    old = relays()
    sh("echo >> /home/tester/.config/quickshell/shell.qml")
    until(lambda: relays() and relays() != old, 20, "a new relay")
    until(lambda: state()["on"], 20, "on again")
    assert len(relays()) == 1 and tinted() >= 1, (relays(), ramps())


@scenario("a service restart keeps it on")
def _():
    sh("systemctl --user -M tester@ restart quickshell.service")
    ready()
    until(lambda: state()["on"], 20, "on again")
    assert len(relays()) == 1 and tinted() >= 1, (relays(), ramps())


@scenario("a killed shell leaves no tint behind; the next one brings it back")
def _():
    # stopped, not restarted, so there's time to look.
    sh("mkdir -p /run/user/1000/systemd/user/quickshell.service.d; printf '[Service]\\nRestart=no\\nKillMode=process\\n' > /run/user/1000/systemd/user/quickshell.service.d/t.conf; systemctl --user -M tester@ daemon-reload")
    sh(f"kill -9 {qs_pid()}")
    try:
        all_off()
    finally:
        sh("rm -r /run/user/1000/systemd/user/quickshell.service.d; systemctl --user -M tester@ daemon-reload; systemctl --user -M tester@ reset-failed quickshell.service || true; systemctl --user -M tester@ restart quickshell.service")
    ready()
    until(lambda: state()["on"], 20, "on again")
    assert tinted() >= 1, ramps()


@scenario("off: no relay, own colors, and a restart leaves it off")
def _():
    set_to("setEnabled", False)
    all_off()
    until(lambda: saved()["on"] is False, 5, "saved off")
    sh("systemctl --user -M tester@ restart quickshell.service")
    ready()
    time.sleep(3)
    assert state()["on"] is False and state()["warmth"] == 90, state()
    all_off()


@scenario("the relay killed: off with a reason, saved off, and it can be turned on again")
def _():
    set_to("setEnabled", True)
    sh(f"kill -9 {relays()[0]}")
    until(lambda: state()["on"] is False, 5, "reads off")
    note = state()["note"]
    assert note, state()
    until(lambda: saved()["on"] is False, 5, "saved off")
    assert tinted() == 0, ramps()
    set_to("setEnabled", True)
    set_to("setEnabled", False)
    return note


@scenario("another program writing to our relay is put right")
def _():
    set_to("setEnabled", True)
    want = ramps()
    for k in (6500, 3000):
        sh(f"as-user busctl --user set-property {BUS} q {k}")
        until(lambda: relay_says() == state()["kelvin"] and ramps() == want, 5, f"back from {k} K")
    assert state()["on"], state()
    set_to("setEnabled", False)


@scenario("another program that keeps writing: off with the reason, own colors, no relay")
def _():
    set_to("setEnabled", True)
    writes = 0
    while relays() and writes < 40:
        machine.execute(f"as-user busctl --user --timeout=2 set-property {BUS} q 3000")
        writes += 1
        time.sleep(0.3)
    all_off()
    s = state()
    assert not s["on"] and not s["busy"] and s["note"] == "Another app is changing the screen colour", s
    until(lambda: saved()["on"] is False, 5, "saved off")
    time.sleep(5)
    all_off()
    set_to("setEnabled", True)
    assert tinted() == 1, ramps()
    set_to("setEnabled", False)
    return f"after {writes} writes"


@scenario("a relay that hangs is killed: off is off")
def _():
    set_to("setEnabled", True)
    sh(f"kill -STOP {relays()[0]}")
    t0 = time.time()
    set_to("setEnabled", False)
    took = time.time() - t0
    all_off()
    set_to("setEnabled", True)
    assert len(relays()) == 1 and tinted() == 1, (relays(), ramps())
    set_to("setEnabled", False)
    all_off()
    return f"after {took:.1f}s"


@scenario("someone else's relay: a failure, and theirs is left alone")
def _():
    machine.execute("as-user systemd-run --user --unit=other wl-gammarelay-rs run")
    until(relays, 5, "the other relay")
    other = relays()
    until(lambda: relay_says() == 6500, 5, "the other relay on the bus")
    sh(f"as-user busctl --user set-property {BUS} q 3000")
    until(lambda: tinted() == 1, 5, "the other relay's tint")
    theirs = ramps()
    s = settled(invoke("setEnabled", True))
    assert s["phase"] == "failed" and s["reason"] == "driver", s
    assert state()["on"] is False, state()
    until(lambda: relays() == other, 5, "only theirs left")
    assert relay_says() == 3000 and ramps() == theirs, (relay_says(), ramps(), theirs)
    sh("as-user systemctl --user stop other")
    return state()["note"]


@scenario("gamma held by another client: a failure, not a stuck on")
def _():
    machine.execute("as-user systemd-run --user --unit=holder dbus-run-session wl-gammarelay-rs run")
    until(relays, 5, "the holder")
    holder = relays()
    t0 = time.time()
    s = settled(invoke("setEnabled", True))
    took = time.time() - t0
    assert s["phase"] == "failed" and s["reason"] == "driver", s
    assert state()["on"] is False and relays() == holder, (state(), relays())
    note = state()["note"]
    sh("as-user systemctl --user stop holder")
    set_to("setEnabled", True)
    assert tinted() >= 1, ramps()
    set_to("setEnabled", False)
    return f"{note}, after {took:.1f}s"


@scenario("the launcher's commands reach it")
def _():
    for words, want in (("turn on night shift", True), ("turn off night shift", False)):
        sh("as-user qs ipc call launcher open")
        time.sleep(2)
        machine.send_chars(words)
        time.sleep(1.5)
        shot(f"launcher-{'on' if want else 'off'}")
        machine.send_key("ret")
        until(lambda: state()["on"] is want and not state()["busy"], 10, words)
        machine.execute("as-user qs ipc call launcher close")


@scenario("stills")
def _():
    sh("as-user qs ipc call control-center open")
    time.sleep(3)
    shot("tile-off")
    set_to("setEnabled", True)
    time.sleep(1)
    shot("tile-on")
    ipc("detail", "night")
    time.sleep(3)
    shot("detail-on")
    set_to("setEnabled", False)
    time.sleep(1)
    shot("detail-off")
    sh("as-user qs ipc call control-center close")


# Launcher.qml's own TypeErrors while a reload tears it down aren't ours.
@scenario("clean log")
def _():
    bad = [l for l in qs_log().splitlines() if re.search(r"Failed to load|is not a type|Binding loop|ReferenceError|NightProvider|TypeError", l) and "launcher/Launcher.qml" not in l]
    assert not bad, "\n".join(bad[:10])


(OUT / "quickshell.log").write_text(qs_log())
(OUT / "niri.log").write_text(sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=niri.service || true"))
report = "\n".join(f"{s} {t} — {n}" for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(report)
print(report)
if STRICT:
    assert all(s == "PASS" for s, _, _ in results), report
