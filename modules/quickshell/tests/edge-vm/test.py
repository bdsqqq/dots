# the edge strips under a VM touchscreen (./test.nix). a touch is
# `slot:x,y@ms` waypoints in the panel's native 0..1 frame (./touchd.py). the
# shell reports `edge.pull` for legacy pulls and for lisgd fallback reports.
import json
import shlex
import time
from datetime import datetime

EDGE = 0.9985  # inside the 8px strip
FLICK = 150  # ms: twice what touchd.py takes for one


def user(cmd: str) -> str:
    return machine.succeed(f"as-user {cmd}")


def ipc(*args: str) -> str:
    return user("qs ipc call " + " ".join(args)).strip()


def layers() -> set[str]:
    return {line.split('"')[1] for line in user("niri msg layers").splitlines() if "Namespace" in line}


def is_open() -> bool:
    return "quickshell-notification-center" in layers()


def controls() -> bool:
    return "quickshell-control-center" in layers()


def bar() -> bool:
    return "quickshell-bar" in layers()


def launcher() -> bool:
    return "quickshell-launcher" in layers()


def workspace() -> int:
    return next(w["idx"] for w in json.loads(user("niri msg --json workspaces")) if w["is_focused"])


def reported(operation: str) -> list[dict]:
    log = machine.succeed("journalctl -q --no-pager -o cat -t quickshell || true")
    out = [json.loads(line) for line in log.splitlines() if line.startswith('{"schemaVersion"')]
    return [e for e in out if e["operation"] == operation]


def lines() -> list[dict]:
    """the shell's `edge.pull` events, each with `t`, when it was, in seconds.
    they are sent half a second later (ShellEvents.qml)."""
    time.sleep(1)
    out = []
    for e in reported("edge.pull"):
        c = e["context"]
        entry = {"zone": c.get("zone"), "by": c["trigger"], "to": c["toState"], "ms": e["durationMs"]}
        entry["t"] = datetime.fromisoformat(e["timestamp"]).timestamp()
        if "progress" in c:
            entry |= {"at": c["progress"], "travel": c["travelPx"], "drift": c["driftPx"]}
        out.append(entry)
    return out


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


def reports(what: str, new: list[dict], lift: tuple[str, str]) -> list[float]:
    """how long after the lift each of lisgd's reports came, in seconds. the
    lift itself must read `lift`, and every report inside the shell's 300ms
    (edge.ts edgeDedupe) must be ignored, however late another one is."""
    lifts = [e for e in new if e["by"] != "fallback"]
    assert [(e["by"], e["to"]) for e in lifts] == [lift], f"{what}: got {new}, want one {lift}"
    late = []
    for e in new:
        if e["by"] != "fallback":
            continue
        late.append(e["t"] - lifts[0]["t"])
        assert late[-1] >= 0.29 or e["to"] == "ignored", f"{what}: {e['to']} {late[-1] * 1000:.0f}ms after the lift: {new}"
    return late


def in_time(what: str, play, lift: tuple[str, str], tries: int = 5):
    """play() until every report comes inside those 300ms: a stalled machine
    may be later, and then the shell opens."""
    for _ in range(tries):
        seen = len(lines())
        got = play()
        late = reports(what, lines()[seen:], lift)
        machine.log(f"=== {what}: reports came {[round(s * 1000) for s in late]}ms after the lift")
        if all(s < 0.29 for s in late):
            return got
        # whichever the late report opened: the next try starts with none.
        close()
        ipc("launcher", "close")
        ipc("control-center", "close")
        time.sleep(1.5)
    raise AssertionError(f"{what}: no report came in time")


def flick(what: str, path: str, shown, close_it, tries: int = 8) -> None:
    """play a flick until the shell saw one, `FLICK` ms from landing to lift at
    most by its own clock: a stalled machine may deliver it as a slow, short
    pull, which rightly goes back. one that was a flick must open."""
    for _ in range(tries):
        seen = len(lines())
        got = touch(path)
        ms = [e["ms"] for e in lines()[seen:] if e["by"] != "fallback"]
        machine.log(f"=== {what}: {got} in {ms}ms")
        if len(ms) != 1 or ms[0] <= FLICK:
            assert got == [("strip", "open"), ("fallback", "ignored")] and shown(), f"{what}: {got} in {ms}ms"
            return
        if shown():
            close_it()
    raise AssertionError(f"{what}: never played in time")


def check_reports() -> None:
    """a late report must not excuse a wrong strip or an early open."""
    def log(strip: str, *fallbacks: tuple[float, str]) -> list[dict]:
        return [{"by": "strip", "to": strip, "t": 10.0}] + [{"by": "fallback", "to": to, "t": 10 + at} for at, to in fallbacks]

    closed = ("strip", "closed")
    assert max(reports("late", log("closed", (0.05, "ignored"), (0.36, "open")), closed)) > 0.29
    for planted in (
        log("closed", (0.05, "open"), (0.36, "ignored")),
        log("closed", (0.05, "open"), (0.36, "open")),
        log("closed", (0.05, "already"), (0.36, "open")),
        log("open", (0.36, "open")),
    ):
        try:
            reports("planted", planted, closed)
        except AssertionError:
            continue
        raise RuntimeError(f"missed {planted}")


def expect(what: str, got, want) -> None:
    machine.log(f"=== {what}: {got}")
    assert got == want, f"{what}: got {got}, want {want}"


def close() -> None:
    ipc("notifications", "close")
    time.sleep(1.2)
    assert not is_open()
    expect("idle", ipc("fluid", "active"), "0")


lisgd_unit = None


def start_lisgd(name: str, wrapper: str = "lisgd-niri") -> None:
    global lisgd_unit
    if lisgd_unit:
        # wait for the entire old service to stop before starting a new reader.
        machine.succeed(f"systemctl stop {lisgd_unit}")
    lisgd_unit = f"lisgd-{name}.service"
    machine.succeed(f"systemd-run --unit={lisgd_unit} --setenv=PATH=/run/current-system/sw/bin /run/current-system/sw/bin/as-user env -u NIRI_SHELL_EDGE_SOCKET {wrapper}")
    time.sleep(2)
    machine.succeed(f"systemctl is-active {lisgd_unit}")


def open_window(name: str = "window") -> None:
    machine.succeed(f"as-user bash -c 'EDGE_TITLE={name} nohup quickshell -p /etc/edge-window.qml >/dev/null 2>&1 &' >/dev/null 2>&1")
    time.sleep(3)


check_reports()
start_all()
machine.wait_for_unit("multi-user.target")
machine.wait_until_succeeds("as-user niri msg layers | grep -q quickshell-edge", timeout=90)
machine.wait_until_succeeds("test -p /run/touch", timeout=20)
time.sleep(5)
start_lisgd("normal")

STRIP_OPEN = [("strip", "open"), ("fallback", "ignored")]
STRIP_CLOSED = [("strip", "closed"), ("fallback", "ignored")]
# an open center's own strip stays above it; the center watches the rest of
# lisgd's edge.
ON_STRIP = [("strip", "already"), ("fallback", "ignored")]
ON_CENTER = [("center", "already"), ("fallback", "ignored")]

expect("a pull across the screen", touch(f"0:{EDGE},0.5@50 0:0.8,0.5@400 0:0.7,0.52@200 0:up@50"), STRIP_OPEN)
assert is_open()
close()
expect("short of half", in_time("short of half", lambda: touch(f"0:{EDGE},0.5@50 0:0.92,0.5@300 0:up@250"), ("strip", "closed")), STRIP_CLOSED)
expect("reversed", in_time("reversed", lambda: touch(f"0:{EDGE},0.5@50 0:0.72,0.5@300 0:0.95,0.5@250 0:up@10"), ("strip", "closed")), STRIP_CLOSED)
assert not is_open()
flick("a flick", f"0:{EDGE},0.5@50 0:0.88,0.5@70 0:up@5", is_open, close)
close()
assert not is_open()
expect("a pull lisgd calls too short, then a swipe beside the strip 630ms later", touch(
    f"0:{EDGE},0.5@50 0:0.98,0.5@80 0:up@120 0:0.985,0.5@380 0:0.7,0.5@240 0:up@10"
), [("strip", "closed"), ("fallback", "open")])
assert is_open()
expect("a swipe left on the open center", touch(f"0:{EDGE},0.5@50 0:0.7,0.5@250 0:up@10"), ON_STRIP)
assert is_open()
expect("a tap on its strip", touch(f"0:{EDGE},0.5@50 0:{EDGE},0.5@30 0:up@30"), [])
assert is_open()
expect("the manual toggle right after a gesture", touch("0:0.985,0.5@50 0:0.8,0.5@200 0:up@10"), ON_CENTER)
ipc("notifications", "toggleCenter")
time.sleep(1.2)
assert not is_open()
# the second moves a little: lisgd forgets to start over after a last finger
# that didn't, and misses the next swipe.
expect("a second finger mid-pull", touch(
    f"0:{EDGE},0.4@50 0:0.8,0.4@300 1:{EDGE},0.7@20 0:0.7,0.4@100 0:up@10 1:{EDGE},0.71@30 1:up@20"
), [("strip", "cancelled")])
assert not is_open()
# a second swipe while the first one's entry still plays: it never moves
# toward the bezel.
machine.log("=== inward during the entry: %s" % touch(f"0:{EDGE},0.5@50 0:0.88,0.5@70 0:up@5 1:{EDGE},0.5@60 1:0.95,0.5@80 1:up@300"))
assert is_open(), "an inward swipe during the entry"
expect("and settles", ipc("fluid", "active"), "0")
close()
# closed by hand right after a pull, then a second, late report of it: lisgd's
# own usually beats the close.
def close_then_report() -> list[tuple[str, str]]:
    seen = len(lines())
    played = touched()
    machine.succeed(
        f"(sleep .5; echo '0:{EDGE},0.5@50 0:0.7,0.5@300 0:up@10' > /run/touch) & "
        f"as-user bash -c 'until [ $(wc -l < /run/touch.done) -gt {played} ]; do sleep .005; done; "
        "qs ipc call notifications toggleCenter & sleep .03; qs ipc call edge fallback right; wait'; sleep 2"
    )
    return [(e["by"], e["to"]) for e in lines()[seen:]]


expect("closed right after a pull", in_time("closed right after a pull", close_then_report, ("strip", "open")), STRIP_OPEN + [("fallback", "ignored")])
assert not is_open(), "a late report doesn't reopen it"


def on_the_open_center() -> list[tuple[str, str]]:
    ipc("notifications", "open")
    time.sleep(1.5)
    return close_then_report()


expect("closed right after a swipe on the open center", in_time("on the open center", on_the_open_center, ("strip", "already")), ON_STRIP + [("fallback", "ignored")])
assert not is_open(), "nor does that of a swipe the open center took"
expect("landed beside the strip", touch("0:0.985,0.5@50 0:0.7,0.5@250 0:up@10"), [("fallback", "open")])
assert is_open()
close()

# legacy mode: lisgd switches workspaces even when the strip had a pull.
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

# ---- one finger: land in the middle of three, never at a boundary where
# a duplicate action would be a no-op. observe settled state, not command logs.
LEFT = 0.0015
BOTTOM = 0.9975
FEEDBACK = "quickshell-edge-feedback"


def column() -> int:
    return json.loads(user("niri msg --json focused-window"))["layout"]["pos_in_scrolling_layout"][0]


def overview() -> bool:
    return json.loads(user("niri msg --json overview-state"))["is_open"]


def navigate(what: str, path: str, target: int) -> None:
    expect(what, touch(path), [])
    expect(what, workspace(), target)
    assert FEEDBACK not in layers() and not is_open(), what


def check_right(what: str, seen: int, turn: int, deeper: float, reported: bool, stream: bool = False) -> None:
    if turn:
        # the handoff releases the holder immediately but lets the exit play.
        machine.wait_until_succeeds('mapped=$(as-user niri msg layers) && ! grep -q quickshell-notification-center <<< "$mapped"', timeout=5)
    events = lines()[seen:]
    strip = [e for e in events if e["by"] == "strip"]
    outcome = "cancelled" if turn else "open" if deeper else "closed"
    expect(what + " pull", [(e["zone"], e["to"]) for e in strip], [("right", outcome)])
    if stream:
        assert not {"at", "travel", "drift"}.intersection(strip[0]), strip
    else:
        assert strip[0]["at"] > 0, strip
    fallback = [(e["zone"], e["to"]) for e in events if e["by"] == "fallback"]
    expect(what + " fallback", fallback, [("right", "ignored")] if reported else [])
    expect(what + " center", is_open(), bool(deeper))
    expect(what + " workspace", workspace(), 3 if stream and not turn else 2)
    assert FEEDBACK not in layers(), what
    if deeper:
        close()


def right_release(what: str, x: float, *, deeper: float = 0, turn: int = 0, long: bool = False, reported: bool = True, stream: bool = False) -> None:
    start = workspace()
    first = f"0:{EDGE},0.5@50 0:{x},0.5@300"
    second = ""
    if deeper:
        second = f"0:{deeper},0.5@180"
    if turn:
        # the long hold adds a slight slant. both net swipes still point inward.
        end = x - 0.009 if long else x
        second = f"0:{end},{(600 + turn) / 1199}@180"

    # lisgd's 1500ms limit includes the pause. send a single replay with
    # no probes between down and lift or competing with the 300ms fallback.
    if not long and not stream:
        seen = len(lines())
        if second:
            touch(f"{first} 0:{x},0.5@250 {second} 0:up@190")
        else:
            touch(f"{first} 0:up@250")
        check_right(what + " timed", seen, turn, deeper, reported)
        if start != 2:
            user(f"niri msg action focus-workspace {start}")
            expect(what + " restored", workspace(), start)

    # independently inspect the same pull beyond lisgd's timeout. touchd
    # owns the lift after the pivot too.
    # fail if the sample ran past lift rather than reading a settled state.
    seen = len(lines())
    probe = "niri msg --json layers; qs ipc call edge heldCenter"
    played = touched()
    commands = [f"echo '{first}' > /run/touch", "sleep 2.2"]
    if second:
        commands.extend([
            f"as-user bash -ec '{probe}'",
            f"echo '{second} 0:up@1050' > /run/touch",
            "sleep .36",
            f"as-user bash -ec '{probe}; niri msg --json workspaces'",
            f'test "$(wc -l < /run/touch.done)" -eq {played + 1}',
        ])
    else:
        commands.extend([f"as-user bash -ec '{probe}; niri msg --json workspaces'", "echo '0:up@10' > /run/touch"])
    *samples, held = map(json.loads, machine.succeed(" && ".join(commands)).splitlines())
    expect(what + " before lift", next(w["idx"] for w in held if w["is_focused"]), start)
    expect(what + " samples", len(samples), 4 if turn or deeper else 2)
    last = 0
    for i in range(0, len(samples), 2):
        names = [layer["namespace"] for layer in samples[i]]
        if stream:
            assert "quickshell-edge" not in names, names
        position = samples[i + 1]
        if turn and i:
            expect(what + " workspace feedback", names.count(FEEDBACK), 1)
            expect(what + " released the slide", position, -1)
        else:
            assert "quickshell-notification-center" in names and FEEDBACK not in names, (what, names)
            assert position > last, (what, last, position)
            last = position
    machine.wait_until_succeeds(f'test "$(wc -l < /run/touch.done)" -eq {played + 2}', timeout=5)
    time.sleep(2)
    check_right(what + " held", seen, turn, deeper, False, stream)


start_lisgd("navigation", "/etc/edge-lisgd")
user("systemctl --user set-environment QS_NAVIGATION=1")
user("systemctl --user restart quickshell")
machine.wait_until_succeeds("test $(as-user niri msg layers | grep -c '\"quickshell-edge\"') -eq 6", timeout=30)
user("niri msg action focus-workspace 3")
open_window()
for side, start, end in (("right", EDGE, 0.99), ("left", LEFT, 0.01)):
    user("niri msg action focus-workspace 3")
    expect("before swiping down", workspace(), 3)
    navigate(f"down the {side} edge", f"0:{start},0.2@50 0:{end},0.7@250 0:up@10", 2)
    user("niri msg action focus-workspace 1")
    expect("before swiping up", workspace(), 1)
    navigate(f"up the {side} edge", f"0:{start},0.8@50 0:{end},0.3@250 0:up@10", 2)

right_release("direct manipulation", 0.92, deeper=0.79)
right_release("short of half", 0.92)
right_release("below lisgd's threshold", 0.9807, reported=False)
right_release("a turn past slop but short of commit", 0.6, turn=34)
user("niri msg action focus-workspace 3")
expect("before turning down", workspace(), 3)
right_release("a pull that turns down", 0.6, turn=120)
user("niri msg action focus-workspace 3")
expect("before the long pause", workspace(), 3)
right_release("long pause then slanted turn", 0.6, turn=120, long=True)
expect("vertical then inward", touch(f"0:{EDGE},0.2@50 0:{EDGE},0.8@250 0:0.8,0.8@250 0:up@250"), [("strip", "open")])
assert is_open() and workspace() == 2 and FEEDBACK not in layers()
close()
navigate("reversed below the threshold", f"0:{LEFT},0.8@50 0:{LEFT},0.3@250 0:{LEFT},0.79@200 0:up@10", 2)
navigate("reversed but still past threshold", f"0:{LEFT},0.8@50 0:{LEFT},0.3@250 0:{LEFT},0.55@200 0:up@10", 3)
user("niri msg action focus-workspace 2")
expect("before the second finger", workspace(), 2)
navigate("a second finger cancels navigation", (
    f"0:{LEFT},0.8@50 0:{LEFT},0.5@250 1:{LEFT},0.2@20 0:{LEFT},0.4@100 0:up@10 1:{LEFT},0.21@30 1:up@20"
), 2)

# 24 panel px down is inside lisgd's corner, but below the top strip.
user("niri msg action focus-workspace 3")
expect("before the overlap", workspace(), 3)
seen = len(lines())
expect("down inside the corner", touch(f"0:{EDGE},0.02@50 0:{EDGE},0.6@300 0:up@10"), [("fallback", "ignored")])
expect("the overlapping corner", [e["zone"] for e in lines()[seen:]], ["topRight"])
expect("only the workspace changed", workspace(), 2)
assert not controls() and not is_open() and FEEDBACK not in layers()
expect("beside the strip still works", touch("0:0.985,0.02@50 0:0.98,0.4@250 0:up@10"), [("fallback", "open")])
assert controls()
ipc("control-center", "close")
time.sleep(1.5)

# the top strips still move their own surfaces, never a navigation bead.
for x, namespace, target, dismiss in (
    (0.15, "quickshell-bar", "bar", "hide"),
    (0.85, "quickshell-control-center", "control-center", "close"),
):
    machine.succeed(f"echo '0:{x},0.0025@50 0:{x},0.4@300' > /run/touch; sleep .7")
    held_layers = layers()
    assert namespace in held_layers and FEEDBACK not in held_layers, held_layers
    expect(target + " direct pull", touch("0:up@10"), STRIP_OPEN)
    assert namespace in layers() and FEEDBACK not in layers()
    ipc(target, dismiss)
    time.sleep(1.5)
    assert namespace not in layers()

# three fingers: lisgd moves the column.
user("niri msg action focus-workspace 1")
open_window()
expect("column", column(), 2)
down = " ".join(f"{i}:{EDGE},{0.3 + i * 0.2:.1f}@10" for i in range(3))
move = " ".join(f"{i}:0.7,{0.3 + i * 0.2:.1f}@150" for i in range(3))
expect("three fingers", touch(f"{down} {move} 0:up@10 1:up@5 2:up@5"), [])
expect("column", column(), 1)
assert not is_open()

user("niri msg action focus-column-last")
open_window()
expect("before swiping right", column(), 3)
expect("right along the bottom", touch(f"0:0.3,{BOTTOM}@50 0:0.7,{BOTTOM}@250 0:up@10"), [])
expect("one column left", column(), 2)
assert FEEDBACK not in layers()
user("niri msg action focus-column-first")
expect("before swiping left", column(), 1)
# touchd keeps the contact between lines. sample and lift in the guest so
# the driver's round trips don't count as a hold.
held = machine.succeed(
    f"echo '0:0.7,{BOTTOM}@50 0:0.3,{BOTTOM}@250' > /run/touch; sleep .7; "
    f"as-user niri msg layers | grep -q {FEEDBACK} && "
    "as-user niri msg --json focused-window && echo '0:up@10' > /run/touch"
)
expect("still held", json.loads(held)["layout"]["pos_in_scrolling_layout"][0], 1)
time.sleep(2)
expect("one column right", column(), 2)
assert FEEDBACK not in layers()
assert not overview()
expect("up from the bottom", touch(f"0:0.5,{BOTTOM}@50 0:0.5,0.5@250 0:up@10"), [])
assert overview() and FEEDBACK not in layers()
user("niri msg action close-overview")
time.sleep(1.5)
assert not overview()

# each turn commits its shorter, perpendicular leg, not the net direction.
user("niri msg action focus-column-first")
expect("overview to column", touch(f"0:0.7,{BOTTOM}@50 0:0.7,0.5@250 0:0.62,0.5@180 0:up@10"), [])
assert not overview() and column() == 2 and FEEDBACK not in layers()
expect("column to overview", touch(f"0:0.7,{BOTTOM}@50 0:0.3,{BOTTOM}@250 0:0.3,0.9@180 0:up@10"), [])
assert overview() and FEEDBACK not in layers()
user("niri msg action close-overview")
time.sleep(1.5)
expect("no column change", column(), 2)

# niri's IPC says the same of a window maximized to the edges and a fullscreen
# one (primitives/niri.ts). when this fails, it can tell them apart: use it.
def layout() -> dict:
    return json.loads(user("niri msg --json focused-window"))["layout"]


user("niri msg action maximize-window-to-edges")
time.sleep(1.5)
maximized = layout()
user("niri msg action maximize-window-to-edges")
time.sleep(1.5)
user("niri msg action fullscreen-window")
time.sleep(1.5)
expect("a fullscreen window reads as a maximized one", layout(), maximized)
assert "quickshell-edge" not in layers(), "no strip over a fullscreen window"
expect("over fullscreen", touch(f"0:{EDGE},0.5@50 0:0.7,0.5@250 0:up@10"), [("fallback", "open")])
close()
# a floating dialog takes the focus; the game stays fullscreen under it.
open_window("dialog")
focused = json.loads(user("niri msg --json focused-window"))
expect("the dialog floats and has the focus", (focused["title"], focused["is_floating"]), ("dialog", True))
machine.log(f"=== tiles: {[(w['title'], w['is_floating'], w['layout']) for w in json.loads(user('niri msg --json windows'))]}")
assert "quickshell-edge" not in layers(), "no strip over a fullscreen window under a dialog"
user("niri msg action close-window")
time.sleep(1.5)
assert "quickshell-edge" not in layers()

# a shell started over it: WAYLAND_DEBUG names every layer surface it makes.
def surfaces(namespace: str) -> int:
    return int(machine.succeed(f"journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service --since @{started} | grep 'get_layer_surface' | grep -c '\"{namespace}\"' || true"))


user("systemctl --user set-environment WAYLAND_DEBUG=1")
started = int(machine.succeed("sleep 1; date +%s"))
user("systemctl --user restart quickshell")
time.sleep(10)
expect("the strip over a fullscreen window, ever", surfaces("quickshell-edge"), 0)
assert surfaces("quickshell-bar") + surfaces("quickshell-corners") + surfaces("quickshell-overlay-host") > 0, "the log does name surfaces"
user("niri msg action fullscreen-window")
time.sleep(1.5)
expect("the strips once it is windowed", surfaces("quickshell-edge"), 6)
# back to legacy pulls for mid-drag takeover, stacking and rotations.
user("systemctl --user unset-environment WAYLAND_DEBUG QS_NAVIGATION")
user("systemctl --user restart quickshell")
time.sleep(8)
start_lisgd("restored")
expect("legacy strips", user("niri msg layers").count('"quickshell-edge"'), 4)

ipc("launcher", "open")
time.sleep(2)
ipc("launcher", "close")
time.sleep(1)
seen = len(lines())
machine.succeed(f"echo '0:{EDGE},0.5@50 0:0.8,0.5@250 0:0.75,0.5@900 0:up@10' > /run/touch; sleep .45; as-user qs ipc call launcher open; sleep 2.5")
expect("the launcher takes it mid-pull", [(e["by"], e["to"]) for e in lines()[seen:]], [("strip", "taken"), ("fallback", "ignored")])
assert "quickshell-launcher" in layers() and not is_open()
ipc("launcher", "close")
time.sleep(1.5)

# ---- the top edge: the bar's quarter, the launcher's half, the controls'
# quarter. lisgd reports the corners' 50px as `topLeft` and `topRight` and the
# rest as `top`, the launcher's.
TOP = 0.0025  # inside the 8px strip
close_controls = lambda: (ipc("control-center", "close"), time.sleep(1.5))
close_launcher = lambda: (ipc("launcher", "close"), time.sleep(1.5))
IGNORED = ("fallback", "ignored")

expect("down from the top right", touch(f"0:0.85,{TOP}@50 0:0.85,0.4@300 0:0.84,0.5@150 0:up@50"), [("strip", "open"), IGNORED])
assert controls() and not bar(), "lisgd's report of it opens nothing else"
expect("and settles", ipc("fluid", "active"), "0")
expect("again on the open panel", touch("0:0.85,0.02@50 0:0.85,0.3@250 0:up@10"), [("controls", "already"), IGNORED])
assert controls() and not bar()
expect("dragged up", touch("0:0.7,0.6@50 0:0.7,0.2@250 0:up@10"), [])
assert not controls()
expect("idle", ipc("fluid", "active"), "0")
expect("in the corner", touch(f"0:0.99,{TOP}@50 0:0.98,0.45@300 0:up@50"), [("strip", "open"), IGNORED])
assert controls()
machine.send_key("esc")
time.sleep(1.5)
assert not controls(), "Escape closes it"
# the first Escape after a keyed open, with the panel barely there.
for _ in range(5):
    ipc("control-center", "open")
    time.sleep(0.3)
    assert controls()
    machine.send_key("esc")
    time.sleep(0.5)
    assert not controls(), "the first Escape after a keyed open"
expect("put back", in_time("put back", lambda: touch(f"0:0.85,{TOP}@50 0:0.85,0.4@300 0:0.85,0.09@250 0:up@10"), ("strip", "closed")), [("strip", "closed"), IGNORED])
assert not controls() and not bar()
# Keep the peek below lisgd's 50px and both pulls in one replay: the next
# finger lands 70ms after lift, without waiting for the controls to close.
seen = len(lines())
expect("the launcher right after a controls peek", touch(
    f"0:0.85,{TOP}@50 0:0.85,0.035@250 0:up@900 "
    f"0:0.5,{TOP}@70 0:0.5,0.3@400 0:0.5,0.45@200 0:up@50"
), [("strip", "closed"), ("strip", "open"), IGNORED])
expect("the two strips", [e["zone"] for e in lines()[seen:] if e["by"] == "strip"], ["topRight", "top"])
assert launcher() and not controls() and not bar()
close_launcher()
# often: its samples fall while the window is still being mapped.
for _ in range(5):
    if controls():
        close_controls()
    flick("a flick", f"0:0.85,{TOP}@50 0:0.85,0.14@70 0:up@5", controls, close_controls)
expect("a tap outside", touch("0:0.3,0.6@50 0:0.3,0.6@30 0:up@30"), [])
assert not controls()
expect("a second finger", touch(f"0:0.85,{TOP}@50 0:0.85,0.3@300 1:0.9,{TOP}@20 0:0.85,0.4@100 0:up@10 1:0.9,0.02@30 1:up@20"), [("strip", "cancelled")])
assert not controls() and not bar()
expect("beside the strip, in the corner", touch("0:0.985,0.02@50 0:0.98,0.4@250 0:up@10"), [("fallback", "open")])
assert controls()
close_controls()
# the notification center from the right edge while the controls are open: they
# leave first, and it still ends up open.
ipc("control-center", "open")
time.sleep(2)
expect("the center over the controls", touch(f"0:{EDGE},0.5@50 0:0.7,0.5@400 0:0.65,0.5@900 0:up@10"), [("strip", "open"), IGNORED])
assert is_open() and not controls()
close()
ipc("bar", "show")
time.sleep(1.5)
assert bar()
expect("the controls from under the bar", touch("0:0.95,0.02@50 0:0.94,0.5@400 0:up@50"), [("bar", "open"), IGNORED])
assert controls() and bar()
close_controls()
expect("a tap on its clock", touch("0:0.95,0.02@50 0:0.95,0.02@30 0:up@30"), [])
assert controls(), "still a tap"
expect("a tap on it again", touch("0:0.95,0.02@50 0:0.95,0.02@30 0:up@30"), [])
time.sleep(1)
assert not controls()
expect("down on the shown bar's own quarter", touch("0:0.15,0.02@50 0:0.15,0.3@250 0:up@10"), [("bar", "already"), IGNORED])
assert bar(), "or lisgd would hide it"
expect("dragged up", touch("0:0.4,0.036@50 0:0.4,0.002@120 0:up@10"), [])
assert not bar()
expect("the bar from the top left", touch(f"0:0.15,{TOP}@50 0:0.15,0.06@300 0:up@50"), [("strip", "open"), IGNORED])
assert bar()
expect("the launcher from under the bar", touch("0:0.5,0.02@50 0:0.5,0.25@300 0:up@30"), [("bar", "open"), IGNORED])
assert launcher() and bar(), "over it"
expect("again on the open launcher", touch("0:0.5,0.02@50 0:0.5,0.25@300 0:up@30"), [("bar", "already"), IGNORED])
assert launcher() and bar()
close_launcher()
ipc("bar", "hide")
time.sleep(1.5)
assert not bar()
expect("idle", ipc("fluid", "active"), "0")

# ---- the droplet: the top's middle. it tears off 96px deep, .12 of the height.
def typed() -> int:
    """how many characters the last thing the launcher ran was found with."""
    return reported("launcher.search")[-1]["context"]["typedCount"]


def keyboard() -> str:
    """what niri says of the launcher's keyboard, "" when it isn't mapped."""
    text = user("niri msg layers")
    if "quickshell-launcher" not in text:
        return ""
    after = text[text.index("quickshell-launcher"):]
    return next(line.split(":")[1].strip().lower() for line in after.splitlines() if "nteractivity" in line)


# a stationary press alone previews the launcher, without taking the keyboard.
# end with sub-slop drift so lisgd resets for the next swipe.
machine.succeed(f"echo '0:0.5,{TOP}@50' > /run/touch; sleep .8")
expect("the keyboard during a hold without a drag", keyboard(), "none")
expect("lift the preview", touch("0:0.5,0.004@40 0:up@10"), [("strip", "closed")])
assert not launcher() and not bar()
expect("idle after the preview", ipc("fluid", "active"), "0")

DROP_OPEN = [("strip", "open"), IGNORED]
expect("a slow pull", touch(f"0:0.5,{TOP}@50 0:0.5,0.06@300 0:0.52,0.2@400 0:0.52,0.3@200 0:up@100"), DROP_OPEN)
assert launcher() and not bar() and not controls()
expect("and settles", ipc("fluid", "active"), "0")
machine.send_key("esc")
time.sleep(1.5)
assert not launcher(), "Escape closes it"
expect("let go at 60px", in_time("let go at 60px", lambda: touch(f"0:0.5,{TOP}@50 0:0.5,0.08@300 0:0.5,0.076@200 0:up@50"), ("strip", "closed")), [("strip", "closed"), IGNORED])
assert not launcher() and not bar()
expect("torn off and put back", in_time("torn off and put back", lambda: touch(f"0:0.5,{TOP}@50 0:0.5,0.25@300 0:0.5,0.06@250 0:0.5,0.055@100 0:up@10"), ("strip", "closed")), [("strip", "closed"), IGNORED])
assert not launcher() and not bar()
expect("idle", ipc("fluid", "active"), "0")
for _ in range(5):
    if launcher():
        close_launcher()
    flick("a flick", f"0:0.5,{TOP}@50 0:0.5,0.09@60 0:up@5", launcher, close_launcher)
expect("a swipe down the open launcher", touch("0:0.3,0.025@50 0:0.3,0.4@250 0:up@10"), [("launcher", "already"), IGNORED])
assert launcher(), "not a tap outside"
expect("a tap outside", touch("0:0.1,0.6@50 0:0.1,0.6@30 0:up@30"), [])
assert not launcher()
# closed and pulled at once: a new drop, not the rest of the exit.
def pull_after_a_close() -> list[tuple[str, str]]:
    ipc("launcher", "open")
    time.sleep(1.5)
    seen = len(lines())
    machine.succeed(f"as-user qs ipc call launcher close; echo '0:0.5,{TOP}@1 0:0.5,0.07@150 0:0.5,0.071@600 0:0.5,0.06@100 0:up@20' > /run/touch; sleep 3")
    return [(e["by"], e["to"]) for e in lines()[seen:]]


expect("pulled right after a close, and put back", in_time("pulled right after a close, and put back", pull_after_a_close, ("strip", "closed")), [("strip", "closed"), IGNORED])
assert not launcher()
# the same with another surface granted meanwhile, or a notice arriving: the
# pull waits for its turn, hangs as a drop with no keyboard, and opens.
# ../edge-qt/tst_droplet.qml measures what is drawn.
for name, over in (
    ("the center", "as-user qs ipc call notifications open"),
    ("the controls", "as-user qs ipc call control-center open"),
    ("a notice", "as-user qs ipc call launcher close; as-user busctl --user call org.freedesktop.Notifications /org/freedesktop/Notifications org.freedesktop.Notifications Notify susssasa{sv}i edge 0 '' over body 0 0 3000"),
):
    ipc("launcher", "open")
    time.sleep(1.5)
    seen = len(lines())
    machine.succeed(f"{over}; sleep .22; echo '0:0.5,{TOP}@1 0:0.5,0.055@60 0:0.5,0.056@3500 0:0.5,0.25@150 0:up@20' > /run/touch; sleep 2")
    assert launcher() and not is_open() and not controls(), f"over {name}: {layers()}"
    expect(f"the keyboard, held over {name}", keyboard(), "none")
    time.sleep(4)
    # no report: lisgd drops a gesture longer than its 1500 ms (niri/home.nix).
    expect(f"pulled over {name}", [(e["by"], e["to"]) for e in lines()[seen:]], [("strip", "open")])
    assert launcher() and keyboard() == "exclusive", name
    close_launcher()
    time.sleep(3)
    expect(f"idle after {name}", ipc("fluid", "active"), "0")
# the bar goes from over the strip: its exit must not let go of the strip's pull.
ipc("bar", "show")
time.sleep(1.5)
machine.succeed(f"as-user qs ipc call bar hide; echo '0:0.5,{TOP}@10 0:0.5,0.06@150 0:0.5,0.061@2500 0:0.5,0.25@100 0:up@20' > /run/touch; sleep 1.5")
assert launcher() and not bar(), "held as the bar goes"
expect("the keyboard, the bar gone", keyboard(), "none")
time.sleep(4)
expect("the keyboard once let go of", keyboard(), "exclusive")
close_launcher()
expect("a second finger", touch(f"0:0.5,{TOP}@50 0:0.5,0.2@300 1:0.6,{TOP}@20 0:0.5,0.3@100 0:up@10 1:0.6,0.02@30 1:up@20"), [("strip", "cancelled")])
assert not launcher() and not bar()
expect("along the edge", touch(f"0:0.4,{TOP}@50 0:0.6,0.006@250 0:up@10"), [])
assert not launcher()
# held: the keyboard stays where it is.
machine.succeed(f"echo '0:0.5,{TOP}@50 0:0.5,0.06@200 0:0.5,0.061@1500 0:0.5,0.2@200 0:0.5,0.201@1800 0:up@10' > /run/touch; sleep .9")
expect("the keyboard while it hangs", keyboard(), "none")
time.sleep(1.6)
expect("the keyboard with it torn off", keyboard(), "none")
time.sleep(3)
expect("the keyboard once let go", keyboard(), "exclusive")
close_launcher()
# typed the moment it is open: every character is there.
TEXT = "hide bar"
for way in ("pull", "key", "pull", "key"):
    before = bar()
    if way == "pull":
        played = touched()
        machine.succeed(f"echo '0:0.5,{TOP}@50 0:0.5,0.09@60 0:up@5' > /run/touch; until [ $(wc -l < /run/touch.done) -gt {played} ]; do sleep .005; done")
        machine.wait_until_succeeds("as-user niri msg layers | grep -A4 quickshell-launcher | grep -qi exclusive", timeout=5)
    else:
        ipc("launcher", "open")
        machine.wait_until_succeeds("as-user niri msg layers | grep -A4 quickshell-launcher | grep -qi exclusive", timeout=5)
    machine.send_chars(TEXT)
    time.sleep(1)
    machine.send_key("ret")
    time.sleep(2)
    expect(f"typed right after a {way}", typed(), len(TEXT))
    assert bar() != before and not launcher(), f"{way}: it ran"
if bar():
    ipc("bar", "hide")
    time.sleep(1.5)
# one owner at a time, whoever comes last.
ipc("control-center", "open")
time.sleep(1.5)
expect("the droplet over the controls", touch(f"0:0.5,{TOP}@50 0:0.5,0.2@300 0:0.5,0.3@900 0:up@50"), DROP_OPEN)
assert launcher() and not controls()
expect("the controls over the launcher", touch(f"0:0.85,{TOP}@50 0:0.85,0.4@400 0:0.85,0.5@900 0:up@50"), DROP_OPEN)
assert controls() and not launcher()
close_controls()
seen = len(lines())
machine.succeed(f"echo '0:0.5,{TOP}@50 0:0.5,0.2@250 0:0.5,0.25@900 0:up@10' > /run/touch; sleep .6; as-user qs ipc call control-center open; sleep 2.5")
expect("the controls take it mid-pull", [(e["by"], e["to"]) for e in lines()[seen:]], [("strip", "taken"), IGNORED])
assert controls() and not launcher()
close_controls()
expect("idle", ipc("fluid", "active"), "0")

# ---- who takes a touch, by niri's own stacking (../edge-qt/tst_shell.qml
# sweeps the masks). windows map in another order each time here.
def notices() -> bool:
    return "quickshell-notifications" in layers()


def notify() -> None:
    user("busctl --user call org.freedesktop.Notifications /org/freedesktop/Notifications org.freedesktop.Notifications Notify susssasa{sv}i edge 0 '' notice body 0 0 60000")
    time.sleep(1.5)
    assert notices()


def tap(x: float, y: float) -> list[tuple[str, str]]:
    return touch(f"0:{x},{y}@50 0:{x},{y}@30 0:up@30")


for name, target, shown in (("launcher", "launcher", launcher), ("center", "notifications", is_open)):
    ipc(target, "open")
    time.sleep(1.5)
    assert shown(), name
    expect(f"the controls over the {name}", touch(f"0:0.85,{TOP}@50 0:0.85,0.4@400 0:0.85,0.5@600 0:up@50"), [("strip", "open"), IGNORED])
    assert controls() and not shown() and not bar(), name
    close_controls()
    for x in (0.1, 0.85):
        ipc(target, "open")
        time.sleep(1.5)
        expect(f"a tap on the top strip over the {name}", tap(x, TOP), [])
        assert not shown(), f"{name}: outside is outside"
    ipc("bar", "show")
    ipc(target, "open")
    time.sleep(1.5)
    assert shown() and bar(), name
    expect(f"the bar's clock over the {name}", tap(0.95, 0.02), [])
    assert controls() and not shown() and bar(), name
    close_controls()
    ipc("bar", "hide")
    time.sleep(1.5)
# its icon opens the launcher, turns it around and closes it.
ipc("bar", "show")
time.sleep(1.5)
for want in (True, False, True, False):
    expect("the bar's launcher icon", tap(0.019, 0.02), [])
    time.sleep(1)
    assert launcher() == want and bar(), f"{want}: {layers()}"
ipc("bar", "hide")
time.sleep(1.5)
# the bar on its way out no longer takes the top; the strip does.
for _ in range(3):
    ipc("bar", "show")
    time.sleep(1.5)
    machine.log("=== right after bar hide: %s" % (seen := len(lines())))
    machine.succeed(f"as-user qs ipc call bar hide; echo '0:0.15,{TOP}@10 0:0.15,0.06@200 0:up@50' > /run/touch; sleep 2.5")
    expect("a pull as the bar leaves", [(e["by"], e["to"]) for e in lines()[seen:]], [("strip", "open"), IGNORED])
    assert bar()
ipc("bar", "hide")
time.sleep(1.5)
# a notice beside the open controls, a tile's height down in the left slot.
NOTICE = (0.1, 0.045)
notify()
ipc("control-center", "open")
time.sleep(1.5)
expect("a tap on the notice", tap(*NOTICE), [])
assert controls(), "not one outside"
user("niri msg action fullscreen-window")
time.sleep(1.5)
assert controls() and "quickshell-edge" not in layers()
notify()
expect("a tap on the notice once a game is under both", tap(*NOTICE), [])
assert controls(), "the catcher came up over it"
expect("a tap beside it", tap(0.3, 0.7), [])
assert not controls()
ipc("control-center", "open")
time.sleep(1.5)
notify()
expect("a tap on the notice over the game", tap(*NOTICE), [])
assert controls()
# no strip there, so the panel has the last 8px too: below its tiles is outside.
expect("the right edge over the game", tap(EDGE, 0.97), [])
assert not controls(), "the game got it"
# the bar on its way in, a tap where it will be: the bar's or outside, never the game's.
for ms in (1, 40, 90):
    ipc("control-center", "open")
    time.sleep(1.5)
    assert controls() and not bar()
    machine.succeed(f"as-user qs ipc call bar show; echo '0:0.3,0.036@{ms} 0:0.3,0.036@10 0:up@10' > /run/touch; sleep 2")
    assert bar() and not controls(), f"the game got it, {ms}ms after bar show"
    ipc("bar", "hide")
    time.sleep(1.5)
# the three above, and the one over the launcher before them.
for i in (1, 2, 3, 4):
    user(f"busctl --user call org.freedesktop.Notifications /org/freedesktop/Notifications org.freedesktop.Notifications CloseNotification u {i}")
time.sleep(1)
assert not notices()
user("niri msg action fullscreen-window")
time.sleep(1.5)

# the display prompt: nothing maps over it, and what it shows is what a tap
# gets. at scale 2 its Keep is where the panel's wi-fi tile would be.
def prompted() -> bool:
    return "quickshell-overlay-host" in layers()


def scale(to: float) -> None:
    got = ipc("controls", "invoke", "displays", "setScale", f"'{json.dumps({'output': 'Virtual-1', 'scale': to})}'")
    assert "accepted" in got, got
    time.sleep(2.5)
    assert prompted(), "no prompt"


scale(2)
ipc("control-center", "open")
ipc("bar", "show")
time.sleep(1.5)
assert prompted() and not controls() and not bar(), f"over the prompt: {layers()}"
touch("0:0.3,0.003@50 0:0.3,0.2@300 0:up@100")
assert prompted() and not launcher(), "nor a droplet"
ipc("control-center", "open")
time.sleep(0.5)
expect("a tap on Keep", tap(0.64, 0.205), [])
assert not prompted(), "Keep didn't get it"
assert controls() and bar(), "they come once it is answered"
# and what is open already stays, under it.
scale(1.5)
assert controls() and bar()
expect("a tap on Keep over the controls", tap(0.605, 0.154), [])
assert not prompted() and controls()
close_controls()
ipc("bar", "hide")
time.sleep(1.5)
expect("idle", ipc("fluid", "active"), "0")

# over a fullscreen window: on release only, as before.
user("niri msg action fullscreen-window")
time.sleep(1.5)
assert "quickshell-edge" not in layers()
expect("the corner over fullscreen", touch(f"0:0.985,{TOP}@50 0:0.98,0.4@250 0:up@10"), [("fallback", "open")])
assert controls()
close_controls()
expect("the top over fullscreen", touch(f"0:0.5,{TOP}@50 0:0.5,0.4@250 0:up@10"), [("fallback", "open")])
assert launcher() and not bar() and not controls()
close_launcher()
expect("its left corner", touch(f"0:0.015,{TOP}@50 0:0.02,0.4@250 0:up@10"), [("fallback", "open")])
assert bar() and not launcher()
ipc("bar", "hide")
user("niri msg action fullscreen-window")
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

# ---- passive fullscreen input. the actual session wrapper replaces the
# standalone shell only here, after the old strip and fallback cases.
def process_args(unit: str, field: str) -> list[str]:
    pid = int(user(f"systemctl --user show {unit} -p MainPID --value"))
    assert pid > 0, unit
    select = " | grep -E '^QS_(NAVIGATION|EDGE_STREAM)='" if field == "environ" else ""
    return machine.succeed(f"tr '\\0' '\\n' < /proc/{pid}/{field}{select}").splitlines()


def start_observer() -> None:
    user("systemctl --user restart quickshell")
    machine.wait_until_succeeds("as-user qs ipc call edge streamReady | grep -qx 1", timeout=30)
    # Ask the current shell, not a journal that also contains earlier sessions.
    machine.wait_until_succeeds("as-user qs ipc call edge liveGlass | grep -qx 1", timeout=30)
    flags = process_args("quickshell", "environ")
    assert "QS_NAVIGATION=1" in flags and "QS_EDGE_STREAM=1" in flags, flags


def app_events() -> list[dict]:
    log = machine.succeed("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=edge-witness.service | grep 'vm-touch {' || true")
    return [json.JSONDecoder().raw_decode(line.split("vm-touch ", 1)[1])[0] for line in log.splitlines()]


def delivered(seen: int, contacts: int = 1, inward: bool = False, bottom: bool = False, top: bool = False) -> None:
    events = app_events()[seen:]
    downs = [e for e in events if e["kind"] == "down"]
    ups = [e for e in events if e["kind"] == "up"]
    assert len(downs) == len(ups) == contacts and not any(e["kind"] == "cancel" for e in events), events
    ids = {e["id"] for e in downs}
    assert len(ids) == contacts and ids == {e["id"] for e in ups}, events
    if top:
        assert downs[0]["y"] < 0.01 and 0.49 < downs[0]["x"] < 0.51, downs
    else:
        assert downs[0]["y" if bottom else "x"] > 0.99, downs
    if contacts == 2:
        assert 0.4 < downs[1]["x"] < 0.6, downs
    if inward:
        assert any(e["kind"] == "move" and e["x"] < 0.85 for e in events), events


def fullscreen_app() -> None:
    focused = json.loads(user("niri msg --json focused-window"))
    expect("fullscreen client", focused["title"], "witness")
    expect("covers the output", sorted(focused["layout"]["tile_size"]), [800, 1280])
    assert not layers().intersection({"quickshell-edge", FEEDBACK, "quickshell-notification-center"})


def feedback_pixels(name: str, path: str) -> None:
    # Let touchd lift on its own (160 + 1090 ms < navigation's 1500 ms).
    # Run grim in the guest; reject a slow sample rather than measuring a pop.
    top = name == "launcher"
    namespace = "quickshell-launcher" if top else FEEDBACK
    prefix = f"/tmp/edge-pixels/{name}"
    grim = "grim -o Virtual-1 -s 1.5 -l 1"
    fullscreen_app()
    expect(name + " live glass", user("qs ipc call edge liveGlass").strip(), "1")
    user(f"{grim} {prefix}-before.png")
    played, seen, first = touched(), len(app_events()), len(lines())
    sample = machine.succeed(
        f"echo '{path} 0:up@1090' > /run/touch && sleep .5 && "
        f"as-user bash -ec '{grim} {prefix}-held.png; niri msg layers' && "
        f'test "$(wc -l < /run/touch.done)" -eq {played}'
    )
    machine.wait_until_succeeds(f'test "$(wc -l < /run/touch.done)" -eq {played + 1}', timeout=5)
    time.sleep(2)
    user(f"{grim} {prefix}-after.png")
    for state in ("before", "held", "after"):
        machine.copy_from_machine(f"{prefix}-{state}.png")
    machine.log(machine.succeed(f"cd /tmp/edge-pixels && python3 /etc/edge-pixels.py {name}"))
    assert '"quickshell-edge"' not in sample and sample.count(f'"{namespace}"') == 1, sample
    layer = sample.split(namespace, 1)[1]
    focus = next(line.split(":")[1].strip().lower() for line in layer.splitlines() if "nteractivity" in line)
    expect(name + " held keyboard", focus, "none")
    delivered(seen, top=top)
    moves = [e for e in app_events()[seen:] if e["kind"] == "move"]
    assert any(e["y"] >= (0.009 if top else 0.52) for e in moves), moves
    expect(name + " release", [(e["by"], e["to"]) for e in lines()[first:]], [("strip", "closed")] if top else [])
    expect(name + " did not navigate", workspace(), 3)
    assert not launcher() and not overview()
    fullscreen_app()


user("niri msg output Virtual-1 transform normal")
time.sleep(1.5)
user("systemctl --user is-active niri.service")
sock = user("printenv NIRI_SOCKET").strip()
marker = user("systemctl --user show-environment | grep '^NIRI_SHELL_EDGE_SOCKET='").strip()
expect("session marker", marker, f"NIRI_SHELL_EDGE_SOCKET={sock}")
machine.succeed(f"systemctl stop {lisgd_unit}")
user("systemd-run --user --unit=edge-three /run/current-system/sw/bin/lisgd-niri")
time.sleep(2)
args = process_args("edge-three", "cmdline")
expect("only the four three-finger bindings", [args[i + 1].split(",")[0] for i, arg in enumerate(args) if arg == "-g"], ["3"] * 4)

# a client with the same uid and socket but outside quickshell.service must
# receive one error and EOF, not an idle subscription or any observed events.
denied = r"""
import json, os, socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(3)
    s.connect(os.environ["NIRI_SOCKET"])
    s.sendall(b'"ShellEdgeStream"\n')
    with s.makefile("rb") as f:
        print(json.dumps(json.loads(f.readline())))
        assert f.read(1) == b""
"""
reply = json.loads(user("python3 -c " + shlex.quote(denied)))
expect("outside quickshell.service", reply, {"Err": "shell edge stream unavailable"})

user("niri msg action focus-workspace 3")
user("systemd-run --user --unit=edge-witness --setenv=EDGE_TITLE=witness /run/current-system/sw/bin/quickshell -p /etc/edge-window.qml")
machine.wait_until_succeeds("as-user niri msg --json focused-window | grep -q witness", timeout=15)
user("niri msg action fullscreen-window")
time.sleep(1.5)
fullscreen_app()
user("systemctl --user unset-environment QS_NAVIGATION QS_EDGE_STREAM")
user("""bash -ec 'd="$XDG_RUNTIME_DIR/systemd/user/quickshell.service.d"; mkdir -p "$d"; ln -s /etc/edge-stream.conf "$d/stream.conf"'""")
user("systemctl --user daemon-reload")
start_observer()
fullscreen_app()
seen = len(app_events())
expect("a tap belongs to the app", tap(EDGE, 0.5), [])
delivered(seen)
fullscreen_app()

# A native launcher pull outlives the switch to fullscreen. Only this strip
# stays mapped until lift. No one-finger lisgd binding or navigation deadline
# applies to the launcher, so wait for the real transition between moves.
user("niri msg action fullscreen-window")
machine.wait_until_succeeds("test $(as-user niri msg layers | grep -c '\"quickshell-edge\"') -eq 6", timeout=10)
expect("windowed witness", json.loads(user("niri msg --json focused-window"))["title"], "witness")
seen, first, played = len(app_events()), len(lines()), touched()
machine.succeed(f"echo '0:0.5,{TOP}@50 0:0.5,0.06@250' > /run/touch")
try:
    machine.wait_until_succeeds("as-user niri msg layers | grep -q quickshell-launcher", timeout=10)
    expect("shallow pull held", keyboard(), "none")
    user("niri msg action fullscreen-window")
    machine.wait_until_succeeds("test $(as-user niri msg layers | grep -c '\"quickshell-edge\"') -eq 1", timeout=10)
    focus = json.loads(user("niri msg --json focused-window"))
    expect("fullscreen under the grab", (focus["title"], focus["layout"]["tile_size"]), ("witness", [1280, 800]))
    expect("still held across fullscreen", keyboard(), "none")
    # Only the post-transition move can tear the drop off (100 logical px).
    # Compare below the shallow drop, both frames fullscreen and still held.
    grab = "grim -s 1 -g '360,120 560x260'"
    user(f"{grab} /tmp/native-shallow.png")
    machine.succeed("echo '0:0.5,0.25@300' > /run/touch")
    machine.wait_until_succeeds(f'test "$(wc -l < /run/touch.done)" -eq {played + 2}', timeout=5)
    time.sleep(1)
    user(f"{grab} /tmp/native-deep.png")
    machine.succeed("magick /tmp/native-{shallow,deep}.png -compose difference -composite "
                    "-threshold 7% -format '%[fx:mean>0.01]' info: | grep -qx 1")
    expect("deep pull still held", keyboard(), "none")
finally:
    lifted = touch("0:up@250")
expect("native lift", lifted, [("strip", "open")])
events = lines()[first:]
assert len(events) == 1 and events[0]["zone"] == "top" and events[0]["travel"] > 150, events
expect("launcher took the release", keyboard(), "exclusive")
assert "quickshell-edge" not in layers()
close_launcher()
fullscreen_app()
expect("only the strip got that drag", app_events()[seen:], [])
expect("same edge now belongs to the game", tap(0.5, TOP), [])
delivered(seen, top=True)
assert not launcher() and not overview()
expect("no navigation across fullscreen", workspace(), 3)
fullscreen_app()

user("mkdir /tmp/edge-pixels")
# ~8 logical px (past the 3px launcher threshold, below ordinary 12px slop);
# 34 physical px down the side (past slop, short of a 50px workspace action).
feedback_pixels("launcher", f"0:0.5,{TOP}@50 0:0.5,0.0125@160")
feedback_pixels("workspace", f"0:{EDGE},0.5@50 0:{EDGE},0.5284@160")

seen = len(app_events())
right_release("fullscreen direct", 0.92, deeper=0.79, stream=True)
delivered(seen, inward=True)
fullscreen_app()

# a second contact in the interior is outside every strip. the app still
# gets both, but the shell must abandon the already armed workspace action.
seen = len(app_events())
navigate("fullscreen second finger", (
    f"0:{EDGE},0.2@50 0:{EDGE},0.4@250 1:0.5,0.5@50 0:{EDGE},0.7@150 0:up@30 1:up@30"
), 3)
delivered(seen, contacts=2)
fullscreen_app()

seen = len(app_events())
right_release("fullscreen workspace pivot", 0.6, turn=120, stream=True)
delivered(seen, inward=True)
expect("exactly one workspace up", workspace(), 2)
user("niri msg action focus-workspace 3")
time.sleep(1.5)
fullscreen_app()
# niri doesn't observe touches during overview. only the temporary bottom
# strip can deliver the second swipe; it must give the game its edge back.
assert not overview()
before = workspace()
swipe_up = f"0:0.5,{BOTTOM}@50 0:0.5,0.6@300 0:up@10"
expect("fullscreen bottom up", touch(swipe_up), [])
assert overview() and FEEDBACK not in layers()
expect("only the overview strip", user("niri msg layers").count('"quickshell-edge"'), 1)
expect("bottom up closes overview", touch(swipe_up), [])
assert not overview()
expect("same workspace after overview", workspace(), before)
fullscreen_app()
seen = len(app_events())
expect("the next bottom tap reaches the game", tap(0.5, BOTTOM), [])
delivered(seen, bottom=True)
fullscreen_app()

# a new authorized subscriber must work after the old one exits. a logical
# right pull at 90 degrees starts at the native top, not the native right.
start_observer()
user("niri msg output Virtual-1 transform 90")
time.sleep(2)
fullscreen_app()
seen = len(app_events())
expect("rotated fullscreen pull", touch("0:0.5,0.0015@50 0:0.5,0.4@400 0:up@250"), [("strip", "open")])
delivered(seen, inward=True)
assert is_open() and FEEDBACK not in layers()
close()
fullscreen_app()

# Last: a real Wayland session lock revokes observation. Never capture the
# lock surface or grant the app a way to unlock it; the VM ends locked.
user("niri msg output Virtual-1 transform normal")
time.sleep(1.5)
fullscreen_app()
user("systemd-run --user --unit=edge-lock /run/current-system/sw/bin/quickshell -p /etc/edge-lock.qml")
secure = "as-user qs ipc -p /etc/edge-lock.qml call probe secure | grep -qx true"
machine.wait_until_succeeds(secure, timeout=15)
machine.wait_until_succeeds("as-user qs ipc call edge streamReady | grep -qx 0", timeout=10)
seen = len(app_events())
expect("no pull through the lock", touch(f"0:0.5,{TOP}@50 0:0.5,0.3@300 0:up@200"), [])
expect("no app input through the lock", app_events()[seen:], [])
assert not launcher() and FEEDBACK not in layers()
machine.succeed(secure)
