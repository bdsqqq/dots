# the wake gate (verticals/wake-gate.c) and niri's power key, on real logind,
# real niri and real suspends (s2idle). machine: ../displays-vm/test.nix. any
# FAIL fails the build, after every scenario has run.
#
# the rule under test: with the screens off, one press of the power button
# lights the desktop, whatever hangs, and nothing but a later press suspends.
import base64
import os
import random
import re
import threading
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
USER = "systemctl --user -M tester@"
TAP = "0:0.5,0.5@0 0:up@60"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def until(pred, timeout: float, what: str):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return
        time.sleep(0.1)
    raise AssertionError(f"timed out after {timeout}s waiting for {what}")


def gate() -> str:
    return machine.execute("pgrep -x quickshell-wake")[1].strip()


def black() -> bool:
    return "quickshell-wake" in sh("as-user niri msg --json layers")


def lit() -> bool:
    """the crtc's atomic `active`, which power-off-monitors clears."""
    state = sh("cat /sys/kernel/debug/dri/0/state")
    return "1" in re.findall(r"crtc\[\d+\]: \S+\n\s+enable=1\n\s+active=(\d)", state)


def volume() -> int:
    """volume presses niri has acted on (its bind writes a line each)."""
    return int(sh("cat /tmp/volume 2>/dev/null | wc -l"))


def slept() -> int:
    return int(sh("cat /sys/power/suspend_stats/success"))


def signal(name: str, what: str = "quickshell-wake") -> None:
    machine.execute(f"pkill -{name} -x {what}")


def shell_signal(name: str) -> None:
    machine.execute(f"{USER} kill --kill-whom=main -s {name} quickshell.service")


def power() -> None:
    machine.send_monitor_command("system_powerdown")


def touch(line: str = TAP) -> None:
    sh(f"echo '{line}' > /tmp/touch")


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
    assert "accepted" in sh("as-user qs ipc call controls invoke displays sleep ''")
    until(lambda: not lit(), 5, "dark")
    time.sleep(0.5)
    assert gate() and black() and not lit()


def desktop(within: float = 2) -> None:
    until(lambda: not black() and lit(), within, "the desktop, lit")
    until(lambda: not gate(), 1, "no gate")


def prompt() -> None:
    until(lit, 3, "lit")
    time.sleep(0.7)
    assert black(), "no prompt"


def keys_work() -> None:
    had = volume()
    machine.send_key("volumeup")
    until(lambda: volume() == had + 1, 5, "niri to hear a volume key")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        n = slept()
        sh("rm -f /tmp/volume")
        try:
            assert not gate() and not black() and lit(), "not at rest"
            fn(n)
            results.append(("PASS", title, ""))
        except Exception as e:  # noqa: BLE001
            results.append(("FAIL", title, f"{type(e).__name__}: {e}"))
        open_eyes()
        machine.log("=== " + " ".join(results[-1]))
        for what in ("quickshell-wake", "systemd-inhibit", "timeout"):
            signal("CONT", what)
        shell_signal("CONT")
        signal("KILL")
        machine.execute("as-user niri msg action power-on-monitors")
        # niri's own 3 s after input lit the screens, and a lock's last second.
        until(lambda: "Wake gate" not in sh("systemd-inhibit --list"), 12, "no lock")
        time.sleep(3)
        machine.wait_until_succeeds("as-user qs ipc call controls read displays", timeout=30)

    return wrap


start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
machine.execute("mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug")
config = sh("readlink -f /home/tester/.config/niri/config.kdl").strip()
sh(f"sed -i 's|^binds {{|binds {{\\n    XF86AudioRaiseVolume {{ spawn \"sh\" \"-c\" \"echo up >> /tmp/volume\"; }}|' {config}")
machine.execute("modprobe uinput; mkfifo /tmp/touch")
machine.execute("python3 /etc/touchd.py /tmp/touch >/tmp/touchd.log 2>&1 &")
time.sleep(5)


@scenario("screens on: nothing runs, volume works, the power button suspends once")
def _(n):
    keys_work()
    power()
    suspends(1, n)
    desktop()
    suspends(1, n)


@scenario("power lights the screens and does not suspend; a later press does")
def _(n):
    dark()
    power()
    desktop()
    suspends(0, n)
    assert lit()
    power()
    suspends(1, n)


@scenario("power, five times in a row: lit, no suspend")
def _(n):
    dark()
    for _ in range(5):
        power()
        time.sleep(0.2)
    desktop()
    suspends(0, n)


@scenario("power twice, a second apart: lit, no suspend")
def _(n):
    dark()
    power()
    time.sleep(1)
    power()
    desktop()
    suspends(0, n)


for wait in (0.1, 1, 4):

    @scenario(f"power {wait} s into the prompt: lit, no suspend; a later press does")
    def _(n, wait=wait):
        dark()
        touch()
        time.sleep(wait)
        power()
        desktop()
        suspends(0, n)
        power()
        suspends(1, n)


@scenario("volume: a prompt, another button starts over, three presses light it, none reach niri")
def _(n):
    dark()
    machine.send_key("volumeup")
    prompt()
    sh("as-user grim -o Virtual-1 /tmp/volume.png")
    machine.send_key("volumeup")
    time.sleep(0.2)
    for _ in range(2):
        machine.send_key("volumedown")
        time.sleep(0.2)
    sh("as-user grim -o Virtual-1 /tmp/volume-2.png")
    assert black(), "another button did not start over"
    machine.send_key("volumedown")
    desktop()
    assert volume() == 0
    keys_work()
    suspends(0, n)


@scenario("volume held down is one press; nobody answers: dark again, twice, no suspend")
def _(n):
    dark()
    for _ in range(2):
        machine.send_monitor_command("sendkey volumeup 3000")
        prompt()
        until(lambda: not lit(), 8, "dark again")
        assert gate() and black()
    suspends(0, n)
    assert volume() == 0 and not lit()


@scenario("touch: taps beside the circle don't count, three on it light the desktop")
def _(n):
    dark()
    touch()
    prompt()
    sh("as-user grim -o Virtual-1 /tmp/touch.png")
    for _ in range(3):
        touch("0:0.05,0.05@0 0:up@60")
        time.sleep(0.2)
    assert black(), "taps at the edge counted"
    for _ in range(3):
        touch()
        time.sleep(0.2)
    desktop()
    suspends(0, n)


@scenario("another key lights the desktop at once, from the dark and from the prompt")
def _(n):
    dark()
    machine.send_key("shift")
    desktop()
    dark()
    touch()
    prompt()
    machine.send_key("shift")
    desktop()
    suspends(0, n)


@scenario("the gate killed: any input lights the desktop, power does not suspend")
def _(n):
    dark()
    signal("KILL")
    time.sleep(1)
    touch()
    desktop()
    dark()
    signal("KILL")
    time.sleep(1)
    power()
    desktop()
    suspends(0, n)


@scenario("the gate stopped in the dark: power lights the desktop")
def _(n):
    dark()
    signal("STOP")
    power()
    desktop()
    suspends(0, n)


@scenario("the gate stopped in the dark, then touched: black, until power")
def _(n):
    dark()
    signal("STOP")
    touch()
    time.sleep(5)
    power()
    desktop()


@scenario("the gate stopped at the prompt: the kernel ends it")
def _(n):
    dark()
    touch()
    prompt()
    signal("STOP")
    desktop(9)
    keys_work()
    suspends(0, n)


@scenario("the shell stopped: volume and power still work")
def _(n):
    dark()
    shell_signal("STOP")
    machine.send_key("volumeup")
    prompt()
    power()
    desktop()
    suspends(0, n)


@scenario("the shell killed: power lights the desktop")
def _(n):
    dark()
    shell_signal("KILL")
    time.sleep(1)
    power()
    desktop()
    suspends(0, n)


@scenario("everything stopped at once, in the dark and at the prompt: power lights the desktop")
def _(n):
    for asking in (False, True):
        dark()
        if asking:
            touch()
            prompt()
            signal("STOP", "systemd-inhibit")
            signal("STOP", "timeout")
        signal("STOP")
        shell_signal("STOP")
        power()
        desktop()
        suspends(0, n)
        shell_signal("CONT")


@scenario("systemctl suspend in the dark suspends once; power wakes it, lit")
def _(n):
    dark()
    threading.Timer(12, power).start()
    sh("systemctl suspend")
    time.sleep(14)
    assert slept() == n + 1
    desktop(5)
    suspends(1, n)


@scenario("the built-in off beside a TV: no gate, a volume button lights the desktop")
def _(n):
    sh("mount -t tmpfs none /sys/class/drm && mkdir /sys/class/drm/card0-eDP-1 && echo disabled > /sys/class/drm/card0-eDP-1/enabled")
    try:
        sh("as-user qs ipc call controls invoke displays sleep ''")
        until(lambda: not lit(), 5, "dark")
        assert not gate() and not black()
        machine.send_key("volumeup")
        desktop()
    finally:
        sh("umount /sys/class/drm")


# whatever happened before it, one press of power ends in the desktop.
ACTS = {
    "volume up": lambda: machine.send_key("volumeup"),
    "volume down": lambda: machine.send_key("volumedown"),
    "touch": touch,
    "stop": lambda: signal("STOP"),
    "continue": lambda: signal("CONT"),
    "kill": lambda: signal("KILL"),
    "stop shell": lambda: shell_signal("STOP"),
}
for seed in range(12):
    rng = random.Random(seed)
    acts = [(rng.choice(sorted(ACTS)), round(rng.random() * 3, 1)) for _ in range(rng.randint(2, 6))]

    @scenario(f"random {seed}: {acts}, power")
    def _(n, acts=acts):
        dark()
        for name, wait in acts:
            ACTS[name]()
            time.sleep(wait)
        if gate() or not lit():
            power()
        desktop()
        suspends(0, n)


for name in ("volume", "volume-2", "touch"):
    # no shared directory to copy through.
    (OUT / f"{name}.png").write_bytes(base64.b64decode(machine.execute(f"base64 -w0 /tmp/{name}.png")[1]))
text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
(OUT / "results.txt").write_text(text)
machine.log("\n" + text)
machine.log(sh("journalctl -q --no-pager | grep -E 'quickshell-wake|will suspend|suspend requested|error suspending' | tail -80 || true"))
assert not [r for r in results if r[0] == "FAIL"], text
