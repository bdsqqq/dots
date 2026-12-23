# the wake gate on real logind, real niri and real suspends (s2idle), ended by
# qemu's keyboard and power button. machine: ../displays-vm/test.nix. any FAIL
# fails the build, after every scenario has run.
import base64
import json
import os
import re
import threading
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
USER = "systemctl --user -M tester@"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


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


def gate() -> dict:
    return json.loads(sh("as-user qs ipc call wake read"))


def black() -> bool:
    return "quickshell-wake" in sh("as-user niri msg --json layers")


def helpers() -> list[str]:
    return machine.execute("pgrep -f '/quickshell-wake$'")[1].split()


def slept() -> int:
    return int(sh("cat /sys/power/suspend_stats/success"))


def volume() -> int:
    """volume presses niri has heard (its bind writes a line each)."""
    return int(sh("if [ -e /tmp/volume ]; then wc -l < /tmp/volume; else echo 0; fi"))


def power() -> None:
    machine.send_monitor_command("system_powerdown")


# a wake that never comes fails its scenario instead of hanging the run: the
# vm's shell only answers again once something wakes it.
rescue = threading.Timer(0, lambda: None)


def fall_asleep() -> int:
    before = slept()
    global rescue
    rescue.cancel()
    rescue = threading.Timer(90, power)
    rescue.start()
    # as the launcher and the power key do: from inside the session.
    sh("as-user niri msg action spawn -- systemctl suspend")
    time.sleep(6)
    return before


def awake(within: float = 4) -> None:
    until(lambda: gate()["mode"] == "awake" and not black(), within, "the desktop")
    until(lambda: not holding(), 3, "no device held")


def holding() -> list[str]:
    return [x for p in helpers() for x in sh(f"ls -l /proc/{p}/fd").splitlines() if "/dev/input/" in x]


def wake_by_key(count: int) -> None:
    """`count`: suspends so far, with this one."""
    machine.send_key("volumeup")
    until(lambda: slept() == count and gate()["mode"] == "gated", 10, f"a gate after suspend {count}")
    assert black()


def ready() -> None:
    until(lambda: gate()["ready"] and gate()["mode"] == "awake", 60, "the gate")


def crtc() -> str:
    """"On"/"Off": the crtc's atomic `active`, which power-off-monitors clears."""
    machine.execute("mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug")
    st = machine.execute("cat /sys/kernel/debug/dri/0/state")[1]
    return "On" if "1" in re.findall(r"crtc\[\d+\]: \S+\n\s+enable=1\n\s+active=(\d)", st) else "Off"


def touch(line: str) -> None:
    sh(f"echo '{line}' > /tmp/touch")


TAP = "0:0.5,0.5@0 0:up@60"


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        try:
            ready()
            sh("rm -f /tmp/volume")
            note, status = fn() or "", "PASS"
        except Exception as e:  # noqa: BLE001
            note, status = f"{type(e).__name__}: {e}", "FAIL"
        rescue.cancel()
        machine.log(f"=== {status} {title} {note}")
        results.append((status, title, str(note)))
        # unless screens are off or on for good: niri would suspend on it.
        mode = machine.execute("as-user qs ipc call wake read")[1]
        if '"gated"' in mode or '"sleeping"' in mode:
            power()
        elif "dark" in mode:
            machine.send_key("shift")
        time.sleep(4)
        machine.execute("as-user niri msg action power-on-monitors")
        machine.execute(f"{USER} start quickshell.service")

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
assert "[s2idle]" in sh("cat /sys/power/mem_sleep")
sh("mkdir -p /run/systemd/user/quickshell.service.d && printf '[Service]\\nKillMode=process\\n' > /run/systemd/user/quickshell.service.d/kill.conf")
sh(f"{USER} daemon-reload && {USER} restart quickshell.service")
config = sh("readlink -f /home/tester/.config/niri/config.kdl").strip()
sh(f"sed -i 's|^binds {{|binds {{\\n    XF86AudioRaiseVolume {{ spawn \"sh\" \"-c\" \"echo up >> /tmp/volume\"; }}|' {config}")
ready()
time.sleep(2)
machine.log(sh("cat /proc/bus/input/devices; cat /sys/power/mem_sleep; for w in /sys/class/wakeup/*; do echo $(cat $w/name) $(readlink -f $w/device); done"))


@scenario("awake: one helper, a delay lock, no device open, volume keys work")
def _():
    assert len(helpers()) == 1 and not holding() and not black()
    locks = json.loads(sh("systemd-inhibit --list --json=short"))
    assert [x["mode"] for x in locks if x["who"] == "Wake gate"] == ["delay"], locks
    machine.send_key("volumeup")
    until(lambda: volume() == 1, 5, "niri to hear a volume key")


@scenario("volume wakes it: black and asking, three presses open it, none reach niri")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("as-user grim -o Virtual-1 /tmp/gate.png")
    machine.send_key("volumeup")
    until(lambda: gate()["count"] == 1, 3, "one press")
    machine.send_key("volumedown")
    until(lambda: gate()["prompt"] == "Press volume down two more times", 3, "another button starting over")
    sh("as-user grim -o Virtual-1 /tmp/gate-1.png")
    machine.send_key("volumedown")
    machine.send_key("volumedown")
    awake()
    assert volume() == 0, "the presses reached niri"
    machine.send_key("volumeup")
    until(lambda: volume() == 1, 5, "volume keys back")
    time.sleep(6)
    assert slept() == n + 1 and gate()["mode"] == "awake", "slept again"


@scenario("nobody answers: it suspends again, and the power button wakes it straight away")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    time.sleep(12)
    power()
    until(lambda: slept() == n + 2, 10, "a second suspend")
    awake()


@scenario("the power button wakes without a gate")
def _():
    n = fall_asleep()
    power()
    until(lambda: slept() == n + 1, 10, "a suspend that ended")
    awake()
    assert '"to":"gated"' not in sh("journalctl -q --no-pager --since -8s _SYSTEMD_USER_UNIT=quickshell.service || true")


@scenario("the power button opens a gate that is asking, and does not suspend")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    time.sleep(3.5)  # past niri's own guard: only our grab keeps it from suspending.
    power()
    awake()
    time.sleep(3)
    assert slept() == n + 1


@scenario("three gates in a row nobody answers: it stays awake")
def _():
    n = fall_asleep()
    for i in (1, 2, 3):
        wake_by_key(n + i)
        if i < 3:
            time.sleep(12)
    until(lambda: gate()["mode"] == "awake", 9, "giving up")
    time.sleep(6)
    assert slept() == n + 3 and not black()


@scenario("a suspend that is refused leaves the desktop")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    machine.execute("systemd-inhibit --what=sleep --mode=block sleep 15 >/dev/null 2>&1 &")
    until(lambda: gate()["mode"] == "awake", 9, "the desktop")
    sh("pkill -x systemd-inhibit")
    assert slept() == n + 1 and not black()


@scenario("the helper killed while asking: the desktop, and keys work")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("kill -9 " + " ".join(helpers()))
    awake()
    machine.send_key("volumeup")
    until(lambda: volume() == 1, 5, "volume keys back")
    until(lambda: gate()["ready"], 10, "a new helper")


@scenario("the shell killed while asking: the desktop, keys work, nothing left")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("systemctl --user -M tester@ kill --kill-whom=main -s KILL quickshell.service")
    until(lambda: not black(), 3, "the black going with it")
    machine.send_key("volumeup")
    until(lambda: volume() == 1, 5, "volume keys back")


@scenario("the shell hung while asking: it is ended and comes back")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("systemctl --user -M tester@ kill --kill-whom=main -s STOP quickshell.service")
    until(lambda: not black(), 25, "the black going")
    ready()
    machine.send_key("volumeup")
    until(lambda: volume() == 1, 5, "volume keys back")


machine.execute("modprobe uinput; mkfifo /tmp/touch")
machine.execute("python3 /etc/touchd.py /tmp/touch >/tmp/touchd.log 2>&1 &")
time.sleep(2)


@scenario("screens off: a touch asks, three taps light the desktop")
def _():
    sh("as-user qs ipc call wake dark")
    until(lambda: crtc() == "Off", 5, "dark")
    assert gate()["mode"] == "dark" and not black()
    touch(TAP)
    until(lambda: gate()["mode"] == "darkGated" and crtc() == "On", 5, "a gate")
    assert black() and gate()["count"] == 0
    sh("as-user grim -o Virtual-1 /tmp/gate-touch.png")
    touch("0:0.05,0.05@0 0:up@60")
    time.sleep(0.5)
    assert gate()["count"] == 0, "a tap at the edge counted"
    for _ in range(3):
        touch(TAP)
        time.sleep(0.2)
    awake()
    assert crtc() == "On"


@scenario("screens off: a brush goes dark again, a key lights it as before")
def _():
    n = slept()
    sh("as-user qs ipc call wake dark")
    until(lambda: crtc() == "Off", 5, "dark")
    touch("0:0.5,0.2@0 0:0.5,0.8@200 0:up@60")
    until(lambda: gate()["mode"] == "darkGated", 5, "a gate")
    until(lambda: gate()["mode"] == "dark" and crtc() == "Off", 9, "dark again")
    machine.send_key("shift")
    awake()
    assert crtc() == "On" and slept() == n


for name in ("gate", "gate-1", "gate-touch"):
    # no shared directory to copy through.
    (OUT / f"{name}.png").write_bytes(base64.b64decode(machine.execute(f"base64 -w0 /tmp/{name}.png")[1]))
text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(text)
(OUT / "quickshell.log").write_text(sh("journalctl -q --no-pager _SYSTEMD_USER_UNIT=quickshell.service || true"))
machine.log("\n" + text)
machine.log(sh("journalctl -q --no-pager _SYSTEMD_USER_UNIT=quickshell.service | grep -i wake | tail -80 || true"))
assert not [r for r in results if r[0] == "FAIL"], text
