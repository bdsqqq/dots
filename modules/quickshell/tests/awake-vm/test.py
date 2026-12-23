# keep awake on real logind and real niri: what the shell says against the
# locks, the processes and what niri tells idle daemons. machine and helpers'
# setup: ../displays-vm/test.nix. any FAIL fails the build, after every
# scenario has run; the last two disturb the session, so they stay last.
import json
import os
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
SCREEN = "/sys/kernel/config/vkms/qs/connectors/c1/status"
USER = "systemctl --user -M tester@"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def ipc(*args: str) -> dict:
    return json.loads(sh("as-user qs ipc call controls " + " ".join(f"'{a}'" for a in args)))


def enabled() -> bool:
    return ipc("read", "awake")["state"]["enabled"]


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


def helpers() -> list[str]:
    return machine.execute("pgrep -f '/quickshell-awake$'")[1].split()


def locks() -> list[str]:
    text = sh("systemd-inhibit --list --json=short")
    # "No inhibitors." even as json.
    found = json.loads(text) if text.startswith("[") else []
    return [f"{x['what']}/{x['mode']}" for x in found if x["who"] == "Keep Awake"]


PROBE = """
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
ShellRoot {
    IdleMonitor { id: idle; timeout: 3; respectInhibitors: true }
    WlSessionLock { id: lock; WlSessionLockSurface { color: "black" } }
    IpcHandler {
        target: "probe"
        function idle(): bool { return idle.isIdle }
        function secure(): bool { return lock.secure }
        function lock(on: bool): void { lock.locked = on }
    }
}
"""


def probe(*args: str) -> str:
    return sh("as-user qs ipc -p /tmp/probe.qml call probe " + " ".join(args)).strip()


def idles() -> bool:
    """what niri tells an idle daemon that asks for 3 s. it sees a cookie
    within a second, and an idle device wakes when one is taken."""
    time.sleep(6)
    return probe("idle") == "true"


def layers() -> str:
    return sh("as-user niri msg --json layers")


def turn_on(op: str = "setEnabled", value="true") -> None:
    r = ipc("invoke", "awake", op, str(value))
    assert "accepted" in r, r
    done = until(lambda: (x := ipc("status", r["accepted"]))["phase"] != "pending" and x, 6, f"{op} {value}")
    assert done["phase"] == "applied", done
    assert enabled() and locks() == ["idle/block"], (ipc("read", "awake"), locks())


def nothing_left(within: float = 3) -> None:
    until(lambda: not helpers() and not locks(), within, "no helper and no lock")


def off(within: float = 3) -> dict:
    until(lambda: not enabled(), within, "off")
    nothing_left(1)
    return ipc("read", "awake")


def shell_ready() -> None:
    until(lambda: ipc("read", "awake")["status"] == "ready", 60, "the shell")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        try:
            note, status = fn() or "", "PASS"
        except Exception as e:  # noqa: BLE001
            note, status = f"{type(e).__name__}: {e}", "FAIL"
        machine.log(f"=== {status} {title} {note}")
        results.append((status, title, str(note)))
        machine.execute(f"echo 1 > {SCREEN}; as-user qs ipc call controls invoke awake setEnabled false")
        time.sleep(1)

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
# systemd must not clean up what the shell itself should.
sh("mkdir -p /run/systemd/user/quickshell.service.d && printf '[Service]\\nKillMode=process\\n' > /run/systemd/user/quickshell.service.d/kill.conf")
sh(f"{USER} daemon-reload && {USER} restart quickshell.service")
shell_ready()
sh(f"cat > /tmp/probe.qml <<'EOF'{PROBE}EOF")
machine.execute("as-user qs -p /tmp/probe.qml >/dev/null 2>&1 &")
until(lambda: probe("idle"), 20, "the idle probe")


@scenario("off: nothing runs, and the device idles")
def _():
    nothing_left()
    assert not enabled() and idles()


@scenario("on: one helper, no surface, no idling; off again: it idles")
def _():
    before = layers()
    turn_on()
    assert len(helpers()) == 1, helpers()
    assert layers() == before, layers()
    assert not idles(), "idled while on"
    sh("as-user qs ipc call controls invoke awake setEnabled false")
    off()
    assert idles(), "still inhibited while off"


@scenario("a screenshot and a locked screen don't let it idle")
def _():
    turn_on()
    sh("as-user niri msg action screenshot")
    time.sleep(1)
    shot = idles()
    machine.send_key("esc")
    probe("lock", "true")
    until(lambda: probe("secure") == "true", 10, "a locked screen")
    locked = idles()
    probe("lock", "false")
    assert not shot and not locked, f"idled: screenshot {shot}, lock {locked}"


@scenario("no screen left: what it says is what is held")
def _():
    turn_on()
    sh(f"echo 2 > {SCREEN}")
    time.sleep(3)
    assert enabled() == bool(locks()), (enabled(), locks())


@scenario("niri's half goes: off, and logind's goes with it")
def _():
    turn_on()
    # takes the name from niri for as long as busctl lives (replace existing).
    name = "org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus RequestName su org.freedesktop.ScreenSaver 2"
    sh(f"as-user busctl --user call {name}")
    assert off()["failure"] is None
    time.sleep(1)
    turn_on()


@scenario("the helper killed: off, and no lock")
def _():
    for sig in ("TERM", "KILL"):
        turn_on()
        sh(f"kill -{sig} {' '.join(helpers())}")
        off()


@scenario("a limit replaced by another never lets go of the locks")
def _():
    turn_on("setFor", 15)
    pid = helpers()
    assert len(pid) == 1, pid
    turn_on("setFor", 60)
    turn_on("setFor", 0)
    assert helpers() == pid
    assert ipc("read", "awake")["state"]["until"] is None


@scenario("the clock set past the limit ends it")
def _():
    turn_on("setFor", 15)
    sh("date -s '+10 minutes'")
    time.sleep(2)
    assert enabled()
    sh("date -s '+6 minutes'")
    assert off()["failure"] is None


@scenario("an asked-for suspend works while on, and sleeping through the limit ends it")
def _():
    slept = "cat /sys/power/suspend_stats/success"
    before = int(sh(slept))
    # a vm has nothing to wake it: the kernel's own test mode suspends devices
    # and clocks, waits, and resumes.
    sh("echo deep > /sys/power/mem_sleep; echo core > /sys/power/pm_test; echo 25 > /sys/module/suspend/parameters/pm_test_delay")
    turn_on("setFor", 1)
    end = float(sh(f"date -d {ipc('read', 'awake')['state']['until']} +%s"))
    until(lambda: end - float(sh("date +%s")) < 15, 60, "the last seconds")
    assert enabled()
    # how far wall time is ahead of the clock that stands still in a suspend.
    asleep = "echo $(date +%s) $(awk '/^now at/ {printf \"%d\", $3 / 1e9}' /proc/timer_list) | awk '{print $1 - $2}'"
    ahead = int(sh(asleep))
    # as the launcher and the power key do: from inside the session.
    sh("as-user niri msg action spawn -- systemctl suspend")
    until(lambda: int(sh(slept)) == before + 1, 60, "a suspend that slept")
    assert int(sh(asleep)) - ahead > 20, "the clocks ran on"
    late = float(sh("date +%s")) - end
    assert late > 5, f"woke {-late}s before the limit"
    # a timer that stood still would have some 15 s to go.
    assert off(2)["failure"] is None


@scenario("a limit ends by itself, on time")
def _():
    turn_on("setFor", 1)
    end = ipc("read", "awake")["state"]["until"]
    left = float(sh(f"date -d {end} +%s.%N")) - float(sh("date +%s.%N"))
    assert 50 < left <= 60, left
    time.sleep(left - 3)
    assert enabled()
    off(5)


@scenario("SIGTERM and SIGKILL to the shell leave nothing, and it comes back off")
def _():
    for sig in ("TERM", "KILL"):
        turn_on()
        sh(f"{USER} kill --kill-whom=main -s {sig} quickshell.service")
        nothing_left()
        sh(f"{USER} start quickshell.service")
        shell_ready()
        time.sleep(1)
        assert not enabled() and not helpers(), sig


@scenario("logind's half goes: off")
def _():
    turn_on()
    sh("systemctl restart systemd-logind")
    off(5)


@scenario("niri dies: nothing left, and a new session starts off")
def _():
    if not enabled():
        turn_on()
    sh("pkill -9 -x niri")
    nothing_left(5)
    sh("rm -f /run/greetd*.run; systemctl restart greetd")
    until(lambda: sh("pgrep -x niri"), 60, "niri")
    machine.wait_until_succeeds("as-user niri msg version", timeout=60)
    shell_ready()
    assert not enabled() and not helpers() and not locks()
    turn_on()


text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(text)
(OUT / "quickshell.log").write_text(sh("journalctl -q --no-pager _SYSTEMD_USER_UNIT=quickshell.service || true"))
machine.log("\n" + text)
assert not [r for r in results if r[0] == "FAIL"], text
