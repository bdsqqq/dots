# niri's power button (./niri-power-key-monitors-off.patch) on real logind and
# real suspends (s2idle). machine: ../quickshell/tests/displays-vm/test.nix.
# any FAIL fails the build, after every scenario has run.
#
# the rule under test: with the monitors off, a press of the power button only
# lights them. with them on, a press suspends, exactly once.
import json
import os
import re
import threading
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def msg(action: str) -> None:
    sh(f"as-user niri msg action {action}")


def until(pred, timeout: float, what: str):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return
        time.sleep(0.1)
    raise AssertionError(f"timed out after {timeout}s waiting for {what}")


def crtcs() -> list[str]:
    """each enabled crtc's atomic `active`, which power-off-monitors clears."""
    state = sh("cat /sys/kernel/debug/dri/0/state")
    return re.findall(r"crtc\[\d+\]: \S+\n\s+enable=1\n\s+active=(\d)", state)


def lit() -> bool:
    return "1" in crtcs()


def slept() -> int:
    return int(sh("cat /sys/power/suspend_stats/success"))


def power() -> None:
    """the ACPI button: press and release at once."""
    machine.send_monitor_command("system_powerdown")


def power_key(ms: int = 100) -> None:
    """the same key from the keyboard, held for a while."""
    machine.send_monitor_command(f"sendkey power {ms}")


def open_eyes() -> None:
    """the power button, should it be asleep; awake, it must not be pressed."""
    t = threading.Timer(4, power)
    t.start()
    sh("true")
    t.cancel()


def suspends(count: int, since: int) -> None:
    time.sleep(6)
    open_eyes()
    time.sleep(1)
    assert slept() - since == count, f"{slept() - since} suspends, not {count}"


def dark() -> None:
    msg("power-off-monitors")
    until(lambda: not lit(), 5, "dark")
    time.sleep(0.5)


def light() -> None:
    until(lit, 3, "lit")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        n = slept()
        try:
            assert lit(), "not lit at the start"
            fn(n)
            results.append(("PASS", title, ""))
        except Exception as e:  # noqa: BLE001
            results.append(("FAIL", title, f"{type(e).__name__}: {e}"))
        open_eyes()
        machine.log("=== " + " ".join(results[-1]))
        machine.execute("pkill -CONT -x niri")
        machine.execute("as-user niri msg action power-on-monitors")
        # niri ignores the power button for 3 s after a resume.
        time.sleep(4)

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
machine.execute("mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug")
# every monitor on, for the ones that light together.
machine.execute("for s in /sys/kernel/config/vkms/*/connectors/*/status; do echo 1 > $s; done")
machine.execute("modprobe uinput; mkfifo /tmp/touch")
machine.execute("python3 /etc/touchd.py /tmp/touch >/tmp/touchd.log 2>&1 &")
time.sleep(5)


@scenario("monitor power IPC: initial state, reconnect while dark, one event per change")
def _(n):
    def listen(name):
        path = f"/tmp/power-{name}"
        machine.execute(f"as-user timeout 30 niri msg --json event-stream > {path} 2>&1 &")

        def events():
            lines = sh(f"grep MonitorsPowerChanged {path} || true").splitlines()
            return [json.loads(line) for line in lines]

        return events

    on = {"MonitorsPowerChanged": {"on": True}}
    off = {"MonitorsPowerChanged": {"on": False}}
    first = listen("start")
    until(lambda: first() == [on], 5, "initial on")
    dark()
    until(lambda: first() == [on, off], 5, "off event")
    second = listen("dark")
    until(lambda: second() == [off], 5, "initial off")
    msg("power-off-monitors")
    msg("power-on-monitors")
    light()
    until(lambda: first() == [on, off, on] and second() == [off, on], 5, "one wake event each")
    assert slept() == n


@scenario("monitors on: power suspends once")
def _(n):
    power()
    suspends(1, n)
    assert lit()


@scenario("monitors off: power lights them all, no suspend; a later press suspends once")
def _(n):
    before = crtcs().count("1")
    dark()
    power()
    light()
    until(lambda: crtcs().count("1") == before, 3, f"{before} monitors")
    machine.log(f"{before} monitors")
    suspends(0, n)
    assert lit()
    power()
    suspends(1, n)


@scenario("monitors off: power twice, a second apart: lit, then the second suspends")
def _(n):
    dark()
    power()
    light()
    time.sleep(1)
    power()
    suspends(1, n)


@scenario("one press from two devices at once: lit, no suspend")
def _(n):
    dark()
    power()
    power_key()
    light()
    suspends(0, n)


@scenario("power held for 3 s: lit, no suspend")
def _(n):
    dark()
    power_key(3000)
    light()
    suspends(0, n)


@scenario("a touch lights them, so power after it suspends once")
def _(n):
    dark()
    sh("echo '0:0.5,0.5@0 0:up@60' > /tmp/touch")
    light()
    time.sleep(0.5)
    power()
    suspends(1, n)


@scenario("lit by power-on-monitors: power suspends once")
def _(n):
    dark()
    msg("power-on-monitors")
    light()
    power()
    suspends(1, n)


@scenario("an off request sent before the press, handled after it: at most one more press, no suspend")
def _(n):
    dark()
    sh("pkill -STOP -x niri")
    machine.execute("(as-user niri msg action power-off-monitors >/tmp/off.log 2>&1; echo $? >/tmp/off.rc) >/dev/null 2>&1 &")
    time.sleep(1)
    power()
    time.sleep(3)
    sh("pkill -CONT -x niri")
    machine.wait_until_succeeds("test -s /tmp/off.rc", timeout=10)
    time.sleep(1.5)
    # niri may handle the request last, and go dark again.
    if not lit():
        machine.log("the request won")
        power()
    light()
    suspends(0, n)


@scenario("an off request right after the press: dark, and power lights it again")
def _(n):
    dark()
    power()
    msg("power-off-monitors")
    time.sleep(1)
    assert not lit(), "the request was lost"
    power()
    light()
    suspends(0, n)


@scenario("asleep with the monitors off: one press wakes it and lights them")
def _(n):
    dark()
    threading.Timer(12, power).start()
    sh("systemctl suspend")
    time.sleep(14)
    assert slept() == n + 1
    # that press alone, before anything else is tried.
    light()
    suspends(1, n)


@scenario("off and power, ten times: lit each time, no suspend")
def _(n):
    for i in range(10):
        dark()
        power()
        light()
        time.sleep(1.1)
        assert lit(), f"dark again, round {i}"
    suspends(0, n)


text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(text)
machine.log("\n" + text)
machine.log(sh("journalctl -q --no-pager | grep -E 'will suspend|suspend requested|error suspending|PM: suspend' | tail -60 || true"))
assert not [r for r in results if r[0] == "FAIL"], text
