# the wake gate on real logind, real niri and real suspends (s2idle), ended by
# qemu's keyboard and power button. machine: ../displays-vm/test.nix. any FAIL
# fails the build, after every scenario has run.
#
# the rule under test: whatever is stopped, killed or held, the desktop is back
# within LIFE seconds of awake time, with the monitors on.
import base64
import json
import os
import random
import re
import threading
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
USER = "systemctl --user -M tester@"
LIFE = 12  # wake-screen.c COVER_LIFE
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


def black() -> bool:
    return "quickshell-wake" in sh("as-user niri msg --json layers")


def watcher() -> list[str]:
    return machine.execute("pgrep -f 'quickshell-wake$'")[1].split()


def gates() -> list[str]:
    return machine.execute("pgrep -f 'quickshell-wake (cover|dark)$'")[1].split()


def signal(name: str, pids: list[str]) -> None:
    if pids:
        machine.execute(f"kill -{name} {' '.join(pids)}")


def shell_signal(name: str) -> None:
    machine.execute(f"{USER} kill --kill-whom=main -s {name} quickshell.service")


def locks() -> list[str]:
    return [x["mode"] for x in json.loads(sh("systemd-inhibit --list --json=short")) if x["who"] == "Wake gate"]


def asking() -> bool:
    """the gate holds its block lock from just before the prompt."""
    return "block" in locks() and black()


def slept() -> int:
    return int(sh("cat /sys/power/suspend_stats/success"))


def volume() -> int:
    """volume presses niri has acted on (its bind writes a line each)."""
    return int(sh("if [ -e /tmp/volume ]; then wc -l < /tmp/volume; else echo 0; fi"))


def crtc() -> str:
    """"On"/"Off": the crtc's atomic `active`, which power-off-monitors clears."""
    machine.execute("mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug")
    st = machine.execute("cat /sys/kernel/debug/dri/0/state")[1]
    return "On" if "1" in re.findall(r"crtc\[\d+\]: \S+\n\s+enable=1\n\s+active=(\d)", st) else "Off"


def power() -> None:
    machine.send_monitor_command("system_powerdown")


def hold(key: str, ms: int) -> None:
    machine.send_monitor_command(f"sendkey {key} {ms}")


def journal(since: str) -> str:
    return sh(f"journalctl -q --no-pager --since '{since}' | grep quickshell-wake: || true")


# a wake that never comes fails its scenario instead of hanging the run: the
# vm's shell only answers again once something wakes it.
rescue = threading.Timer(0, lambda: None)


def fall_asleep(limit: float = 60) -> int:
    before = slept()
    global rescue
    rescue.cancel()
    rescue = threading.Timer(limit, power)
    rescue.start()
    # as the launcher and the power key do: from inside the session.
    sh("as-user niri msg action spawn -- systemctl suspend")
    time.sleep(7)
    return before


def open_eyes() -> None:
    """the power button, should it be asleep; awake, it must not be pressed."""
    t = threading.Timer(4, power)
    t.start()
    sh("true")
    t.cancel()


def desktop(within: float = 4) -> None:
    until(lambda: not black() and crtc() == "On", within, "the desktop, lit")
    until(lambda: "block" not in locks(), 4, "no block lock")


def wake_by_key(count: int) -> None:
    """`count`: suspends so far, with this one."""
    machine.send_key("volumeup")
    until(lambda: slept() == count and asking(), 8, f"a gate after suspend {count}")
    time.sleep(0.5)


def ready() -> None:
    until(lambda: json.loads(sh("as-user qs ipc call wake read"))["ready"] and locks() == ["delay"], 60, "the helper")


def three(key: str = "volumeup") -> None:
    for _ in range(3):
        machine.send_key(key)
        time.sleep(0.3)


def keys_work() -> None:
    had = volume()
    machine.send_key("volumeup")
    until(lambda: volume() == had + 1, 5, "niri to hear a volume key")


def dark() -> None:
    sh("as-user qs ipc call wake dark")
    until(lambda: crtc() == "Off", 5, "dark")


def touch(line: str) -> None:
    sh(f"echo '{line}' > /tmp/touch")


TAP = "0:0.5,0.5@0 0:up@60"


def dock(on: bool) -> None:
    """mains power, beside vkms's own external connectors."""
    if on:
        sh("mount -t tmpfs none /sys/class/power_supply && mkdir /sys/class/power_supply/AC && cd /sys/class/power_supply/AC && echo Mains > type && echo 1 > online")
        sh("bash -c 'grep -l ^connected /sys/class/drm/*/status'")
    else:
        machine.execute("umount /sys/class/power_supply")


def alarm_on() -> None:
    sh("as-user notify-send -u critical Battery 'about to run out'")
    until(lambda: json.loads(sh("as-user qs ipc call wake read"))["critical"], 5, "a critical notification")


def reset() -> None:
    rescue.cancel()
    open_eyes()
    signal("CONT", watcher() + gates())
    shell_signal("CONT")
    machine.execute("pkill -x systemd-inhibit")
    dock(False)
    machine.execute(f"{USER} restart quickshell.service")
    time.sleep(3)
    signal("KILL", gates())
    machine.execute("as-user niri msg action power-on-monitors")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        started = sh("date '+%F %T'").strip()
        try:
            ready()
            sh("rm -f /tmp/volume")
            note, status = fn() or "", "PASS"
        except Exception as e:  # noqa: BLE001
            note, status = f"{type(e).__name__}: {e}", "FAIL"
        rescue.cancel()
        open_eyes()
        machine.log(f"=== {status} {title} {note}\n{journal(started)}")
        results.append((status, title, str(note)))
        reset()

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
assert "[s2idle]" in sh("cat /sys/power/mem_sleep")
sh("mkdir -p /run/systemd/user/quickshell.service.d && printf '[Service]\\nKillMode=process\\nTimeoutStopSec=3\\n' > /run/systemd/user/quickshell.service.d/kill.conf")
sh(f"{USER} daemon-reload && {USER} restart quickshell.service")
config = sh("readlink -f /home/tester/.config/niri/config.kdl").strip()
sh(f"sed -i 's|^binds {{|binds {{\\n    XF86AudioRaiseVolume {{ spawn \"sh\" \"-c\" \"echo up >> /tmp/volume\"; }}|' {config}")
ready()
time.sleep(2)
machine.execute("modprobe uinput; mkfifo /tmp/touch")
machine.execute("python3 /etc/touchd.py /tmp/touch >/tmp/touchd.log 2>&1 &")
time.sleep(2)


@scenario("awake: one watcher, a delay lock, no gate, no device open, volume keys work")
def _():
    assert len(watcher()) == 1 and not gates() and not black()
    assert "/dev/input" not in sh(f"ls -l /proc/{watcher()[0]}/fd")
    keys_work()


@scenario("volume wakes it: black and asking, three presses open it, none reach niri")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("as-user grim -o Virtual-1 /tmp/gate.png")
    machine.send_key("volumeup")
    time.sleep(0.3)
    machine.send_key("volumedown")
    time.sleep(0.3)
    machine.send_key("volumedown")
    time.sleep(0.3)
    sh("as-user grim -o Virtual-1 /tmp/gate-2.png")
    assert black(), "another button did not start over"
    machine.send_key("volumedown")
    desktop()
    assert volume() == 0, "the presses reached niri"
    keys_work()
    time.sleep(6)
    assert slept() == n + 1 and not black(), "slept again"


@scenario("nobody answers: it suspends again, and the power button wakes it straight away")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    time.sleep(12)
    power()
    until(lambda: slept() == n + 2, 10, "a second suspend")
    desktop()


@scenario("the power button wakes without a gate")
def _():
    n = fall_asleep()
    power()
    until(lambda: slept() == n + 1, 10, "a suspend that ended")
    desktop()


@scenario("the power button opens a gate that is asking, and does not suspend")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    time.sleep(2.5)  # past niri's own guard: only the block lock keeps it from suspending.
    power()
    desktop(3)
    time.sleep(4)
    assert slept() == n + 1


@scenario("the power button in a gate's last moments: never a third state")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    time.sleep(4.2)
    power()
    time.sleep(8)
    open_eyes()
    desktop(LIFE)
    return f"{slept() - n} suspends"


@scenario("three gates in a row nobody answers: it stays awake")
def _():
    n = fall_asleep(90)
    for i in (1, 2, 3):
        wake_by_key(n + i)
        if i < 3:
            time.sleep(12)
    desktop(9)
    time.sleep(6)
    assert slept() == n + 3 and not black()


@scenario("a suspend that is refused leaves the desktop")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    machine.execute("systemd-inhibit --what=sleep --mode=block sleep 25 >/dev/null 2>&1 &")
    desktop(LIFE)
    assert slept() == n + 1


@scenario("a held key is one press, and the waking press is none")
def _():
    n = fall_asleep()
    hold("volumeup", 2500)
    until(lambda: slept() == n + 1 and asking(), 8, "a gate")
    time.sleep(2.2)  # the gate lasts 5 s
    assert black(), "the held key opened it"
    three()
    desktop()
    assert volume() == 0


@scenario("a keyboard unplugged while asking: the other one still opens it")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    sh("python3 /etc/plug.py")
    three()
    desktop()


@scenario("the gate killed while asking: the desktop, and keys work")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("KILL", gates())
    desktop()
    keys_work()
    assert locks() == ["delay"]


@scenario("the gate stopped while asking: the kernel ends it")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("STOP", gates())
    desktop(LIFE + 1)
    keys_work()
    time.sleep(3)
    assert slept() == n + 1


@scenario("the watcher stopped while asking: the presses still open it")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("STOP", watcher())
    three()
    desktop()


@scenario("the watcher stopped while asking, nobody there: the kernel ends the gate")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("STOP", watcher())
    desktop(LIFE + 1)
    keys_work()
    assert slept() == n + 1


@scenario("the watcher and the gate both stopped: the kernel ends the gate")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("STOP", watcher() + gates())
    desktop(LIFE + 1)
    keys_work()


@scenario("the watcher killed while asking: the desktop, and a new one")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    signal("KILL", watcher())
    desktop()
    ready()


@scenario("the shell killed while asking: the desktop, keys work, nothing left")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    had = watcher() + gates()
    shell_signal("KILL")
    desktop()
    keys_work()
    assert not set(had) & set(watcher() + gates())


@scenario("the shell stopped while asking: presses open it; nobody there, it wakes")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    shell_signal("STOP")
    desktop(LIFE + 1)
    keys_work()
    time.sleep(3)
    assert slept() == n + 1, "suspended without the shell's word"


@scenario("the shell stopped before the suspend: it wakes normally")
def _():
    shell_signal("STOP")
    n = fall_asleep()
    machine.send_key("volumeup")
    until(lambda: slept() == n + 1, 8, "awake")
    desktop(5)


@scenario("docked: no gate")
def _():
    dock(True)
    n = fall_asleep()
    machine.send_key("volumeup")
    until(lambda: slept() == n + 1, 8, "awake")
    desktop()


@scenario("docked while asking: no suspend")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    dock(True)
    desktop(LIFE)
    time.sleep(3)
    assert slept() == n + 1


@scenario("a critical notification: no gate, and none stays")
def _():
    alarm_on()
    n = fall_asleep()
    machine.send_key("volumeup")
    until(lambda: slept() == n + 1, 8, "awake")
    desktop()


@scenario("a critical notification while asking: the desktop")
def _():
    n = fall_asleep()
    wake_by_key(n + 1)
    alarm_on()
    desktop(3)
    assert slept() == n + 1


@scenario("screens off, after a suspend: a touch asks, three taps light the desktop")
def _():
    n = fall_asleep()
    power()
    until(lambda: slept() == n + 1, 10, "awake")
    desktop()
    dark()
    touch(TAP)
    until(lambda: crtc() == "On", 5, "lit")
    time.sleep(0.7)
    assert black()
    sh("as-user grim -o Virtual-1 /tmp/gate-touch.png")
    for _ in range(3):
        touch("0:0.05,0.05@0 0:up@60")
        time.sleep(0.2)
    assert black(), "taps at the edge counted"
    for _ in range(3):
        touch(TAP)
        time.sleep(0.2)
    desktop()
    assert slept() == n + 1


@scenario("screens off: a brush goes dark again, and again; a key lights them and goes no further")
def _():
    n = slept()
    dark()
    for _ in range(2):
        touch("0:0.5,0.2@0 0:0.5,0.8@200 0:up@60")
        until(lambda: crtc() == "On", 5, "lit")
        until(lambda: crtc() == "Off", 9, "dark again")
    machine.send_key("volumeup")
    desktop()
    assert slept() == n and volume() == 0
    keys_work()


@scenario("screens off, asking: a key opens it and does not reach the app under it")
def _():
    dark()
    touch(TAP)
    until(lambda: crtc() == "On", 5, "lit")
    time.sleep(0.7)
    machine.send_key("volumeup")
    desktop()
    assert volume() == 0


@scenario("screens off, three fast taps: lit")
def _():
    dark()
    for _ in range(3):
        touch("0:0.5,0.5@0 0:up@30")
    time.sleep(12)
    # too early to count, they leave it dark; a key must light it either way.
    machine.send_key("shift")
    desktop()


@scenario("screens off with a critical notification up: a touch lights the desktop")
def _():
    alarm_on()
    dark()
    touch(TAP)
    desktop()


@scenario("screens off, then a suspend: lit once awake")
def _():
    dark()
    n = fall_asleep()
    power()
    until(lambda: slept() == n + 1, 10, "awake")
    desktop()


@scenario("screens off, the gate stopped: a touch gets the desktop")
def _():
    dark()
    signal("STOP", gates())
    touch(TAP)
    desktop(11)


@scenario("screens off, the gate, the watcher or the shell killed: lit")
def _():
    dark()
    signal("KILL", gates())
    desktop()
    dark()
    signal("KILL", watcher())
    desktop()
    ready()
    dark()
    shell_signal("KILL")
    desktop()


# random orders of everything above, on one line each.
ACTS = {
    "press": lambda: machine.send_key("volumeup"),
    "other": lambda: machine.send_key("volumedown"),
    "hold": lambda: hold("volumeup", 1500),
    "power": power,
    "stop gate": lambda: signal("STOP", gates()),
    "kill gate": lambda: signal("KILL", gates()),
    "stop watcher": lambda: signal("STOP", watcher()),
    "kill watcher": lambda: signal("KILL", watcher()),
    "stop shell": lambda: shell_signal("STOP"),
    "touch": lambda: touch(TAP),
    "plug": lambda: machine.execute("python3 /etc/plug.py"),
}
for seed in range(12):
    rng = random.Random(seed)
    from_dark = rng.random() < 0.3
    acts = [(rng.choice(sorted(ACTS)), round(rng.random() * 1.5, 1)) for _ in range(rng.randint(1, 4))]

    @scenario(f"random {seed}: {'dark, ' if from_dark else ''}{acts}")
    def _():
        if from_dark:
            dark()
        n = fall_asleep(120)
        machine.send_key("volumeup")
        time.sleep(1.5)
        for name, wait in acts:
            t = threading.Timer(6, power)  # it may be asleep again
            t.start()
            ACTS[name]()
            t.cancel()
            time.sleep(wait)
        time.sleep(LIFE + 2)
        open_eyes()
        desktop(LIFE + 1)
        count = slept() - n
        # one asked for, two of its own; a power press may add its own.
        assert count <= 3 + sum(a == "power" for a, _ in acts), count
        signal("CONT", watcher())
        shell_signal("CONT")
        ready()
        keys_work()
        return f"{count} suspends"


for name in ("gate", "gate-2", "gate-touch"):
    # no shared directory to copy through.
    (OUT / f"{name}.png").write_bytes(base64.b64decode(machine.execute(f"base64 -w0 /tmp/{name}.png")[1]))
text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(text)
(OUT / "quickshell.log").write_text(sh("journalctl -q --no-pager | grep -E 'quickshell|niri' | tail -4000 || true"))
machine.log("\n" + text)
assert not STRICT or not [r for r in results if r[0] == "FAIL"], text
