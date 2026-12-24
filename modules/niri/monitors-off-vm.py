# helpers for the VM tests of niri with the monitors off (./check.nix), before
# their scenarios. ends with niri up; `finish` reports, and fails the build if
# any scenario did.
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
machine.execute("modprobe uinput; mkfifo /tmp/touch")
machine.execute("python3 /etc/touchd.py /tmp/touch >/tmp/touchd.log 2>&1 &")
time.sleep(5)


def finish() -> None:
    text = "\n".join(f"{s} {t} {n}".rstrip() for s, t, n in results) + "\n"
    (OUT / "results.txt").write_text(text)
    machine.log("\n" + text)
    machine.log(sh("journalctl -q --no-pager | grep -E 'will suspend|suspend requested|error suspending|PM: suspend' | tail -60 || true"))
    assert not [r for r in results if r[0] == "FAIL"], text


