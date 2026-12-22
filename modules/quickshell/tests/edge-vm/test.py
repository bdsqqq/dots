# the right edge strip under a real touchscreen (./test.nix). a touch is
# `slot:x,y@ms` waypoints in the panel's native 0..1 frame (./touchd.py). the
# shell logs one `edge {…}` line per gesture and per toggle from lisgd.
import json
import time

EDGE = 0.9985  # inside the 8px strip


def user(cmd: str) -> str:
    return machine.succeed(f"as-user {cmd}")


def ipc(*args: str) -> str:
    return user("qs ipc call " + " ".join(args)).strip()


def layers() -> set[str]:
    return {line.split('"')[1] for line in user("niri msg layers").splitlines() if "Namespace" in line}


def is_open() -> bool:
    return "quickshell-notification-center" in layers()


def workspace() -> int:
    return next(w["idx"] for w in json.loads(user("niri msg --json workspaces")) if w["is_focused"])


def lines() -> list[dict]:
    log = machine.succeed("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service | grep -o 'edge {.*}' || true")
    return [json.loads(line[5:]) for line in log.splitlines()]


def touched() -> int:
    return int(machine.succeed("touch /run/touch.done; wc -l < /run/touch.done"))


def touch(path: str) -> list[tuple[str, str]]:
    """play one gesture; what the shell logged for it, as (by, to)."""
    seen, played = len(lines()), touched()
    machine.succeed(f"echo '{path}' > /run/touch")
    end = time.time() + 20
    while touched() == played and time.time() < end:
        time.sleep(0.1)
    time.sleep(2)
    return [(e["by"], e["to"]) for e in lines()[seen:]]


def expect(what: str, got, want) -> None:
    machine.log(f"=== {what}: {got}")
    assert got == want, f"{what}: got {got}, want {want}"


def close() -> None:
    ipc("notifications", "close")
    time.sleep(1.2)
    assert not is_open()
    expect("idle", ipc("fluid", "active"), "0")


def start_lisgd(name: str) -> None:
    machine.execute("systemctl stop 'lisgd-*'")
    machine.succeed(f"systemd-run --unit=lisgd-{name} --setenv=PATH=/run/current-system/sw/bin /run/current-system/sw/bin/as-user lisgd-niri")
    time.sleep(2)


def open_window() -> None:
    machine.succeed("as-user bash -c 'nohup quickshell -p /etc/edge-window.qml >/dev/null 2>&1 &' >/dev/null 2>&1")
    time.sleep(3)


start_all()
machine.wait_for_unit("multi-user.target")
machine.wait_until_succeeds("as-user niri msg layers | grep -q quickshell-edge", timeout=90)
machine.wait_until_succeeds("test -p /run/touch", timeout=20)
time.sleep(5)
start_lisgd("normal")

STRIP_OPEN = [("strip", "open"), ("fallback", "duplicate")]
STRIP_CLOSED = [("strip", "closed"), ("fallback", "duplicate")]

expect("a pull across the screen", touch(f"0:{EDGE},0.5@50 0:0.8,0.5@400 0:0.7,0.52@200 0:up@50"), STRIP_OPEN)
assert is_open()
close()
expect("short of half", touch(f"0:{EDGE},0.5@50 0:0.92,0.5@300 0:up@250"), STRIP_CLOSED)
expect("reversed", touch(f"0:{EDGE},0.5@50 0:0.72,0.5@300 0:0.95,0.5@250 0:up@10"), STRIP_CLOSED)
assert not is_open()
expect("a flick", touch(f"0:{EDGE},0.5@50 0:0.88,0.5@70 0:up@5"), STRIP_OPEN)
close()
expect("landed beside the strip", touch("0:0.985,0.5@50 0:0.7,0.5@250 0:up@10"), [("fallback", "open")])
assert is_open()
close()

open_window()
user("niri msg action focus-workspace-down")
open_window()
expect("workspace", workspace(), 2)
expect("down the edge", touch(f"0:{EDGE},0.2@50 0:0.99,0.7@250 0:up@10"), [])
expect("workspace", workspace(), 1)
expect("up the edge", touch(f"0:{EDGE},0.8@50 0:0.99,0.3@250 0:up@10"), [])
expect("workspace", workspace(), 2)
expect("a pull that turns down", touch(f"0:{EDGE},0.1@50 0:0.98,0.1@30 0:0.95,0.75@250 0:up@10"), [("strip", "closed")])
expect("workspace", workspace(), 1)
assert not is_open()

user("niri msg action fullscreen-window")
time.sleep(1.5)
assert "quickshell-edge" not in layers(), "no strip over a fullscreen window"
expect("over fullscreen", touch(f"0:{EDGE},0.5@50 0:0.7,0.5@250 0:up@10"), [("fallback", "open")])
close()
user("niri msg action fullscreen-window")
time.sleep(1.5)
assert "quickshell-edge" in layers()

ipc("launcher", "open")
time.sleep(2)
ipc("launcher", "close")
time.sleep(1)
seen = len(lines())
machine.succeed(f"echo '0:{EDGE},0.5@50 0:0.8,0.5@250 0:0.75,0.5@900 0:up@10' > /run/touch; sleep .45; as-user qs ipc call launcher open; sleep 2.5")
expect("the launcher takes it mid-pull", [(e["by"], e["to"]) for e in lines()[seen:]], [("strip", "taken"), ("fallback", "duplicate")])
assert "quickshell-launcher" in layers() and not is_open()
ipc("launcher", "close")
time.sleep(1.5)

# the logical right edge, in the panel's native frame.
for name, start, far, end in (
    ("90", "0.5,0.0015", "0.5,0.35", "0.5,0.45"),
    ("180", "0.001,0.5", "0.2,0.5", "0.3,0.5"),
    ("270", "0.5,0.9985", "0.5,0.7", "0.5,0.6"),
):
    user(f"niri msg output Virtual-1 transform {name}")
    time.sleep(1.5)
    start_lisgd(f"r{name}")
    got = touch(f"0:{start}@50 0:{far}@300 0:{end}@200 0:up@50")
    # lisgd learns the rotation of a built-in panel only, which this isn't.
    expect(f"rotated {name}", [e for e in got if e[0] == "strip"], [("strip", "open")])
    assert is_open()
    close()
