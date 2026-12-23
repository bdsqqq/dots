# the displays vertical end to end (./test.nix). connectors: Virtual-1 is the
# "built-in" (always connected), Virtual-2/Virtual-3 externals (vkms
# configfs status 1 connected / 2 disconnected; each write is a drm hotplug
# uevent). displays.json names Virtual-1 the built-in and carries a
# builtinOff rule for make/model "Unknown"/"Unknown", which every vkms
# connector reports (no EDID). the rule turning the panel off opens the
# "keep this display setting?" prompt; unanswered, the panel comes back.
#
# each scenario records PASS / FAIL / XFAIL (expected to fail until a fix
# lands) / XPASS. STRICT (set by test.nix) fails the build on a FAIL;
# otherwise it always finishes and writes results.txt.
import json
import os
import re
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
VKMS = "/sys/kernel/config/vkms/qs/connectors"
B, E1, E2 = "Virtual-1", "Virtual-2", "Virtual-3"
SETTLE = 6  # seconds the shell gets to react to a hotplug
# scenarios that depend on review findings still being fixed.
XFAIL: dict[int, str] = {}
results: list[tuple[int, str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def user(cmd: str) -> str:
    return machine.succeed(f"as-user {cmd}")


def outputs() -> dict:
    return json.loads(user("niri msg --json outputs"))


def enabled() -> set[str]:
    return {k for k, v in outputs().items() if v.get("logical") is not None}


def connected() -> set[str]:
    return set(outputs().keys())


def transform(name: str) -> str:
    o = outputs().get(name)
    return (o or {}).get("logical", {}).get("transform", "?") if o and o.get("logical") else "off"


def plug(conn: str, on: bool) -> None:
    n = conn.split("-")[1]
    sh(f"echo {1 if on else 2} > {VKMS}/c{n}/status")


def ipc(*args: str) -> str:
    quoted = " ".join("'" + a.replace("'", "'\\''") + "'" for a in args)
    return user(f"qs ipc call controls {quoted}").strip()


def read_displays() -> dict:
    return json.loads(ipc("read", "displays"))


def invoke(op: str, inp: dict | None) -> dict:
    return json.loads(ipc("invoke", "displays", op, "" if inp is None else json.dumps(inp)))


def until(pred, timeout: float, what: str, every: float = 0.25):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = pred()
            if last:
                return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(every)
    raise AssertionError(f"timed out after {timeout}s waiting for {what} (last: {last!r})")


def qs_log() -> str:
    return sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=quickshell.service || true")


def qs_pid() -> int:
    return int(sh("systemctl --user -M tester@ show -p MainPID --value quickshell.service").strip())


def safe() -> str | None:
    """'' if the layout is safe, else what's wrong: something on, and the
    panel on whenever no external is (both on is fine)."""
    on = enabled()
    if not on:
        return "no output enabled"
    if B not in on and not (on - {B}):
        return f"panel off with no external on: {sorted(on)}"
    return ""


def keep_rule(want: set[str]) -> None:
    """the rule's panel-off prompt is up on the external: Enter keeps it."""
    until(lambda: enabled() == want, 15, f"panel off by rule: {sorted(want)}")
    time.sleep(1.5)
    machine.send_key("ret")
    time.sleep(1)


def reset() -> None:
    """externals unplugged, their runtime overrides cleared, panel on."""
    for c in (E1, E2):
        plug(c, False)
    for c in (E1, E2):
        machine.execute(f"as-user niri msg output {c} on")
        machine.execute(f"as-user niri msg output {c} transform normal")
    until(lambda: enabled() == {B}, 15, "reset: only the panel on")
    time.sleep(1)


def scenario(n: int, title: str):
    def wrap(fn):
        machine.log(f"=== scenario {n}: {title}")
        start = time.time()
        try:
            note = fn() or ""
            status = "XPASS" if n in XFAIL else "PASS"
        except Exception as e:  # noqa: BLE001
            note = f"{type(e).__name__}: {e}"
            status = "XFAIL" if n in XFAIL else "FAIL"
            if n in XFAIL:
                note += f" [expected: {XFAIL[n]}]"
        note = f"{note} ({time.time() - start:.1f}s)"
        machine.log(f"=== scenario {n}: {status} {note}")
        results.append((n, status, title, note))
        try:
            reset()
        except Exception as e:  # noqa: BLE001
            machine.log(f"reset after {n} failed: {e}")
        return fn

    return wrap


class Poll:
    """samples niri's outputs every 100 ms in the VM while open."""

    def __init__(self, name: str):
        self.dir = f"/tmp/poll-{name}"

    def __enter__(self):
        sh(f"install -d -o tester {self.dir}")
        machine.execute(f"as-user poll {self.dir} >/dev/null 2>&1 &")
        time.sleep(0.5)
        return self

    def __exit__(self, *a):
        sh(f"touch {self.dir}/stop-poll")
        time.sleep(0.4)

    def samples(self) -> list[dict]:
        text = sh(f"cat {self.dir}/poll.jsonl || true")
        return [json.loads(l) for l in text.splitlines() if l.strip()]


# ---- boot

start_all()
machine.wait_for_unit("qs-displays-setup.service")
machine.succeed("test -e /dev/dri/card0")
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_until_succeeds("as-user niri msg --json outputs | jq -e 'has(\"Virtual-1\")'", timeout=60)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
until(lambda: read_displays().get("status") == "ready", 60, "displays vertical ready")
machine.log(sh("udevadm info -q path /dev/dri/card0; uname -r; as-user niri msg outputs"))

# does flipping a vkms connector emit a real udev event?
mon = "/tmp/udev-probe.txt"
machine.execute(f"timeout 4 udevadm monitor --udev --subsystem-match=drm > {mon} 2>&1 &")
time.sleep(1)
plug(E1, True)
time.sleep(1.5)
plug(E1, False)
time.sleep(2)
probe = sh(f"cat {mon}")
machine.log(f"udev probe:\n{probe}")
assert re.search(r"UDEV.*change.*card0 \(drm\)", probe), "no udev change event from vkms status writes"
reset()


@scenario(1, "boot: panel on, external unplugged, tile hidden, clean log")
def s1():
    r = read_displays()
    outs = r["state"]["outputs"]
    assert [o["name"] for o in outs] == [B], f"outputs {outs}"
    assert outs[0]["builtin"] and outs[0]["enabled"], outs[0]
    # displaysTileShown is outputs.length >= 2
    assert len(outs) < 2
    bad = [l for l in qs_log().splitlines() if re.search(r"(?i)(displays|DisplaysProvider|Registry\.qml|Logic\.js).*(error|warn)|(TypeError|ReferenceError).*(displays|Logic)", l)]
    assert not bad, "\n".join(bad[:10])
    return "1 output, builtin, tile hidden"


@scenario(2, "hotplug external with a builtinOff rule: panel off only after the external is on; unkept, it comes back")
def s2():
    with Poll("s2") as p:
        t0 = time.time()
        plug(E1, True)
        until(lambda: E1 in enabled(), 10, "external enabled")
        until(lambda: len(read_displays()["state"]["outputs"]) == 2, 10, "shell sees 2 outputs")
        until(lambda: enabled() == {E1}, SETTLE + 4, "panel off by rule")
        took = time.time() - t0
        # nobody keeps the prompt: the panel comes back on its own.
        until(lambda: B in enabled(), 25, "panel back on after the unkept prompt")
        back = time.time() - t0 - took
        time.sleep(1)
    samples = p.samples()
    for s in samples:
        assert s["on"], f"a moment with no output enabled: {s}"
        if B not in s["on"]:
            assert E1 in s["on"], f"panel off before the external was on: {s}"
    assert 12 <= back <= 22, f"panel back {back:.1f}s after going off, want ~15"
    return f"panel off {took:.1f}s after plug, back {back:.1f}s later; {len(samples)} samples, never dark"


@scenario(3, "unplug the external: panel back on")
def s3():
    plug(E1, True)
    keep_rule({E1})
    t0 = time.time()
    plug(E1, False)
    until(lambda: enabled() == {B}, 10, "panel back on")
    return f"panel on {time.time() - t0:.1f}s after unplug"


@scenario(4, "two externals, one disabled; unplug the enabled one: panel on")
def s4():
    plug(E1, True)
    plug(E2, True)
    keep_rule({E1, E2})
    time.sleep(1)
    r = invoke("setEnabled", {"output": E2, "on": False})
    assert "accepted" in r, r
    until(lambda: enabled() == {E1}, 10, f"{E2} off")
    time.sleep(2)
    plug(E1, False)
    until(lambda: B in enabled(), 10, "panel back on")
    return "panel on"


@scenario(5, "rotate external via IPC: auto-revert after 15 s; Enter keeps it")
def s5():
    plug(E1, True)
    keep_rule({E1})
    time.sleep(1)
    r = invoke("setTransform", {"output": E1, "transform": "90"})
    assert "accepted" in r, r
    t0 = time.time()
    until(lambda: transform(E1) == "90", 10, "transform 90 in niri")
    until(lambda: transform(E1) == "Normal", 25, "auto-revert to Normal")
    took = time.time() - t0
    assert 13 <= took <= 22, f"reverted after {took:.1f}s, want ~15"
    time.sleep(2)
    # keep: the prompt takes on-demand keyboard focus when it maps; Enter keeps.
    r = invoke("setTransform", {"output": E1, "transform": "90"})
    assert "accepted" in r, r
    until(lambda: transform(E1) == "90", 10, "transform 90 again")
    time.sleep(1.5)
    machine.send_key("ret")
    time.sleep(20)
    assert transform(E1) == "90", f"kept change reverted: {transform(E1)}"
    return f"reverted after {took:.1f}s; Enter kept it"


@scenario(6, "guard: turning off the last enabled output is refused")
def s6():
    assert enabled() == {B}
    r = invoke("setEnabled", {"output": B, "on": False})
    time.sleep(3)
    assert enabled() == {B}, f"panel went off: {enabled()}"
    assert "error" in r, f"not refused: {r}"
    return f"refused: {r}"


@scenario(7, "kill the shell mid-revert: the unconfirmed change rolls back after restart")
def s7():
    plug(E1, True)
    keep_rule({E1})
    time.sleep(1)
    r = invoke("setTransform", {"output": E1, "transform": "90"})
    assert "accepted" in r, r
    until(lambda: transform(E1) == "90", 10, "transform 90")
    pid = qs_pid()
    sh(f"kill -9 {pid}")
    until(lambda: qs_pid() not in (0, pid), 20, "quickshell restarted")
    until(lambda: read_displays().get("status") == "ready", 30, "restarted shell ready")
    until(lambda: transform(E1) == "Normal", 30, "rolled back after restart")
    return "rolled back"


@scenario(8, "niri config reload changing the panel's block: still a safe state")
def s8():
    plug(E1, True)
    keep_rule({E1})
    time.sleep(1)
    cfg = "/home/tester/.config/niri/config.kdl"
    sh(f"cp {cfg} /tmp/config.kdl.bak")
    sh(f"sed -i 's|^    mode \"1920x1200\"|    mode \"1920x1200\"\\n    transform \"normal\"|' {cfg}")
    try:
        time.sleep(1)
        early = sorted(enabled())
        time.sleep(SETTLE + 1)
        why = safe()
        assert why == "", f"{why} (1 s after reload: {early})"
    finally:
        sh(f"cp /tmp/config.kdl.bak {cfg}")
        time.sleep(2)
    return f"safe after reload (1 s after: {early})"


@scenario(9, "burst: flip the external 10/11 times fast, end safe")
def s9():
    notes = []
    for flips in (10, 11):
        for i in range(flips):
            plug(E1, i % 2 == 0)
            time.sleep(0.05)
        want_ext = flips % 2 == 1
        until(lambda: (E1 in connected()) == want_ext, 10, "connector state settled")
        time.sleep(SETTLE)
        why = safe()
        assert why == "", f"after {flips} flips: {why}"
        notes.append(f"{flips}: {sorted(enabled())}")
        reset()
    return "; ".join(notes)


@scenario(10, "idle: quickshell CPU and no repeated spawns")
def s10():
    time.sleep(5)
    pid = qs_pid()
    # one in-VM command over 10 s: new pids (the loop's own 2 per sample
    # included), quickshell's utime+stime ticks, and who its children are: the
    # same two processes throughout, neither using the cpu nor even waking.
    out = sh(
        f"p={pid}; t() {{ awk '{{print $14+$15}}' /proc/$1/stat; }}; "
        "kids() { for k in $(pgrep -P $p); do echo $k $(cat /proc/$k/comm) $(t $k) "
        "$(awk '/ctxt/ {n += $2} END {print n}' /proc/$k/status); done; }; "
        "kids > /tmp/kids-a; : > /tmp/kids-seen; "
        "a=$(cat /proc/sys/kernel/ns_last_pid); ta=$(t $p); "
        "for i in $(seq 100); do sleep 0.1; pgrep -lP $p >> /tmp/kids-seen; done; "
        "b=$(cat /proc/sys/kernel/ns_last_pid); tb=$(t $p); "
        "kids > /tmp/kids-b; echo $((b - a)) $((tb - ta))"
    ).split()
    pids, ticks = int(out[0]), int(out[1])
    before, after = ([x.split() for x in sh(f"cat /tmp/kids-{n}").splitlines()] for n in "ab")
    seen = sorted(sh("sort -u /tmp/kids-seen").splitlines())
    kids = ", ".join(f"{x[1]} {int(y[2]) - int(x[2])} ticks {int(y[3]) - int(x[3])} switches" for x, y in zip(before, after))
    note = f"{ticks} ticks/10s (CLK_TCK 100), {pids} new pids, children: {kids}; seen {seen}"
    assert ticks <= 30, note
    assert sorted(x[1] for x in before) == ["quickshell-wake", "udevadm"], note
    assert seen == sorted(" ".join(x[:2]) for x in before), note
    assert before == after, note
    # the loop itself costs 2 pids per sample (sleep, pgrep).
    assert pids - 200 <= 10, note
    return note


@scenario(11, "vrr: readback matches niri; unsupported outputs refuse setVrr and list no row")
def s11():
    plug(E1, True)
    keep_rule({E1})
    time.sleep(1)
    o = outputs()
    pub = {x["name"]: x for x in read_displays()["state"]["outputs"]}
    for name in (B, E1):
        assert pub[name]["vrr"] == o[name]["vrr_enabled"], (name, pub[name], o[name]["vrr_enabled"])
        assert pub[name]["vrrSupported"] == o[name]["vrr_supported"], (name, pub[name], o[name]["vrr_supported"])
    # vkms has no vrr: the op is refused, never sent to niri.
    if not o[B]["vrr_supported"]:
        r = invoke("setVrr", {"output": B, "on": True})
        assert r.get("error") == "unavailable", r
    return f"vrr {B}: supported={o[B]['vrr_supported']} enabled={o[B]['vrr_enabled']}"


# ---- connect modes, primary, sleep (the displays redesign). every vkms
# connector reads make/model "Unknown"/"Unknown", so a rule applies to both
# externals alike. rules are switched by rewriting the seeded displays.json
# in place (the provider watches it); each scenario puts the seeded rules back.

RULES = "/home/tester/.config/quickshell/controlcenter/displays.json"
SEEDED = sh(f"cat {RULES}")


def set_rules(connect: str | None = None, primary: str | None = None, raw: str | None = None) -> None:
    if raw is None:
        o: dict = {"builtin": B}
        if primary:
            o["primary"] = primary
        o["monitors"] = [{"make": "Unknown", "model": "Unknown", "connect": connect, "remember": False}] if connect else []
        raw = json.dumps(o, indent=2) + "\n"
    sh(f"cat > {RULES} <<'RULES_EOF'\n{raw}RULES_EOF")
    want = [] if connect is None else [connect]
    if raw == SEEDED:
        want = ["replace"]
    until(lambda: [m.get("connect") for m in read_displays()["state"]["rules"]] == want, 10, f"rules reloaded: {want}")


def restore_rules() -> None:
    set_rules(raw=SEEDED)


@scenario(12, "off asks first in the UI; ipc (already explicit) turns off straight, and the keep prompt still follows")
def s12():
    # extend, so the panel is still on when we turn it off: the seeded rule
    # (replace) would already have turned it off, making the off a no-op.
    set_rules(connect="extend")
    plug(E1, True)
    until(lambda: enabled() == {B, E1}, 15, "both on (extend)")
    time.sleep(1)
    # the confirm is a view step (Sections.qml / the swap tile); ipc and the
    # launcher's confirm entry reach the same checked op afterwards.
    r = invoke("setEnabled", {"output": B, "on": False})
    assert "accepted" in r, r
    until(lambda: enabled() == {E1}, 10, "panel off")
    until(lambda: B in enabled(), 25, "panel back after the unkept prompt")
    restore_rules()
    return "off, then the 15 s keep prompt reverted it"


def logical(name: str) -> dict | None:
    return (outputs().get(name) or {}).get("logical")


def overlaps(a: dict, b: dict) -> bool:
    return a["x"] < b["x"] + b["width"] and b["x"] < a["x"] + a["width"] and a["y"] < b["y"] + b["height"] and b["y"] < a["y"] + a["height"]


def layers() -> list[dict]:
    raw = json.loads(user("niri msg --json layers"))
    return raw if isinstance(raw, list) else []


def layer_outputs(ns: str) -> list[str]:
    return sorted(str(l.get("output")) for l in layers() if l.get("namespace") == ns)


def focused() -> str:
    return (json.loads(user("niri msg --json focused-output")) or {}).get("name", "")


def mirror_pids() -> list[int]:
    out = machine.execute("pgrep -f '^[^ ]*wl-mirror[^ ]* .*--fullscreen-output'")[1]
    return [int(x) for x in out.split()]


def dpms(name: str) -> str:
    """"On"/"Off": the crtc's atomic `active` (debugfs), which niri's
    power-off-monitors clears; sysfs dpms as a fallback."""
    machine.execute("mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug")
    st = machine.execute("cat /sys/kernel/debug/dri/0/state")[1]
    act = re.findall(r"crtc\[\d+\]: \S+\n\s+enable=1\n\s+active=(\d)", st)
    if act:
        return "On" if "1" in act else "Off"
    return sh(f"cat /sys/class/drm/card0-{name}/dpms").strip()


@scenario(13, "extend: both on, side by side, no overlap")
def s13():
    set_rules("extend")
    try:
        plug(E1, True)
        until(lambda: enabled() == {B, E1}, 10, "both enabled")

        def placed():
            a, b = logical(B), logical(E1)
            return a and b and not overlaps(a, b) and a["y"] == b["y"] == 0 and (a, b)

        a, b = until(placed, 10, "side by side, no overlap")
        time.sleep(SETTLE)
        assert enabled() == {B, E1}, f"after settle: {sorted(enabled())}"
        return f"{B} {a['x']},{a['y']} {a['width']}w; {E1} {b['x']},{b['y']} {b['width']}w"
    finally:
        restore_rules()


@scenario(14, "replace: the keep prompt shows; Enter keeps the panel off; unplug brings it back")
def s14():
    set_rules("replace")
    try:
        plug(E1, True)
        until(lambda: enabled() == {E1}, 15, "panel off by rule")
        prompt = until(lambda: layer_outputs("quickshell-overlay-host"), 5, "keep prompt layer mapped")
        time.sleep(1.5)
        machine.send_key("ret")
        time.sleep(20)
        assert enabled() == {E1}, f"kept panel-off reverted: {sorted(enabled())}"
        t0 = time.time()
        plug(E1, False)
        until(lambda: enabled() == {B}, 10, "panel back on")
        return f"prompt on {prompt}; kept 20 s; panel on {time.time() - t0:.1f}s after unplug"
    finally:
        restore_rules()


@scenario(15, "mirror: wl-mirror in its own scope while plugged, gone on unplug; panel stays on")
def s15():
    set_rules("mirror")
    try:
        plug(E1, True)
        until(lambda: enabled() == {B, E1}, 10, "both enabled")
        pids = until(mirror_pids, 15, "wl-mirror running")
        cmd = sh(f"tr '\\0' ' ' < /proc/{pids[0]}/cmdline")
        cg = sh(f"cat /proc/{pids[0]}/cgroup").strip()
        assert f"--fullscreen-output {E1} {B}" in cmd, cmd
        assert re.search(r"/run-[^/]+\.scope$", cg), f"not in its own scope: {cg}"
        assert "quickshell.service" not in cg, cg
        time.sleep(3)
        assert enabled() == {B, E1}, f"panel went off: {sorted(enabled())}"
        plug(E1, False)
        until(lambda: not mirror_pids(), 10, "wl-mirror stopped")
        assert B in enabled()
        return f"pid {pids[0]} {cg.split('/')[-1]}; stopped on unplug"
    finally:
        restore_rules()


@scenario(16, "primary: setPrimary on the external puts it at 0,0, focuses it, popups open there")
def s16():
    set_rules("extend")
    try:
        plug(E1, True)
        until(lambda: enabled() == {B, E1}, 10, "both enabled")
        until(lambda: (logical(B) or {}).get("x") == 0, 10, "panel at 0,0 first")
        sh(f"as-user niri msg action focus-monitor {B}")
        # the shell's readback lags niri's: setPrimary on an output it hasn't read is "stale".
        until(lambda: [o["name"] for o in read_displays()["state"]["outputs"] if o["enabled"]] == [B, E1], 10, "shell sees both on")
        until(lambda: (lambda x: "accepted" in x and x)(invoke("setPrimary", {"output": E1})), 10, "setPrimary accepted")
        until(lambda: read_displays()["state"].get("primary") == E1, 10, "published primary")
        until(lambda: (logical(E1) or {}).get("x") == 0 and logical(E1)["y"] == 0, 10, f"{E1} at 0,0")
        a = logical(B)
        assert a and a["x"] >= logical(E1)["width"], f"panel not right of it: {a}"
        f = until(lambda: focused() == E1 and E1, 10, f"niri focus on {E1}")
        # also with the focus elsewhere: a window without its output's name lands on the focused one.
        for focus in (E1, B):
            user(f"niri msg action focus-monitor {focus}")
            until(lambda: focused() == focus, 10, f"focus on {focus}")
            until(lambda: not layer_outputs("quickshell-launcher"), 10, "launcher gone")
            user("qs ipc call launcher open")
            try:
                on = until(lambda: layer_outputs("quickshell-launcher"), 10, "launcher mapped")
            finally:
                user("qs ipc call launcher close")
            assert on == [E1], f"focus on {focus}, launcher on {on}"
        return f"{E1} 0,0, panel x={a['x']}; focused {f}; launcher on {on}"
    finally:
        restore_rules()


@scenario(17, "only screen's off = sleep: monitors power down, output stays enabled, a key wakes it")
def s17():
    assert enabled() == {B}
    before = dpms(B)
    r = invoke("sleep", None)
    assert "accepted" in r, r
    until(lambda: dpms(B) == "Off", 10, f"{B} dpms Off")
    assert enabled() == {B}, f"output disabled: {sorted(enabled())}"
    time.sleep(2)
    assert dpms(B) == "Off", "woke by itself"
    machine.send_key("shift")
    until(lambda: dpms(B) == "On", 10, "woken by a key")
    return f"crtc {before} → Off (output still enabled) → On after a key"


# ---- stills: the detail card (orientation icons, modes + vrr, the on switch).

stills = []
try:
    plug(E1, True)
    keep_rule({E1})
    ipc("detail", "displays")
    time.sleep(2)
    machine.screenshot("still-displays-detail")
    stills.append("still-displays-detail")
except Exception as e:  # noqa: BLE001
    machine.log(f"still failed: {e}")
    stills.append(f"failed: {e}")
reset()


# ---- recordings: glass block-out off (glass surfaces then show in captures
# and refract a frozen copy of themselves: fine for a recording).

def record(name: str, body) -> None:
    d = f"/tmp/rec-{name}"
    sh(f"install -d -o tester {d}")
    machine.execute(f"as-user record {d} >/dev/null 2>&1 &")
    time.sleep(1.5)
    try:
        body()
    finally:
        sh(f"touch {d}/stop")
        time.sleep(1)
    sh(f"cd {d} && encode {d} rec-{name}")
    machine.copy_from_machine(f"{d}/rec-{name}.mp4")
    machine.copy_from_machine(f"{d}/rec-{name}.gif")


recorded = []
try:
    sh(": > /home/tester/.config/niri/glass.kdl")
    time.sleep(2)
    reset()
    ipc("detail", "displays")
    time.sleep(1)

    def r2():
        plug(E1, True)
        keep_rule({E1})
        ipc("detail", "displays")
        time.sleep(3)

    record("s2-hotplug", r2)
    recorded.append("s2-hotplug")

    def r3():
        time.sleep(1)
        plug(E1, False)
        until(lambda: enabled() == {B}, 10, "panel on")
        ipc("detail", "displays")
        time.sleep(3)

    record("s3-unplug", r3)
    recorded.append("s3-unplug")

    plug(E1, True)
    keep_rule({E1})
    time.sleep(1)

    def r5():
        invoke("setTransform", {"output": E1, "transform": "90"})
        until(lambda: transform(E1) == "90", 10, "rotated")
        until(lambda: transform(E1) == "Normal", 25, "reverted")
        time.sleep(2)

    record("s5-rotate-revert", r5)
    recorded.append("s5-rotate-revert")
except Exception as e:  # noqa: BLE001
    machine.log(f"recording failed: {e}")
    recorded.append(f"failed: {e}")


# ---- stills (grim per output, glass block-out already off above):
# the display tile, the list with two displays, a display page (folded
# resolution/refresh, orientation icons, "When connected"), the turn-off
# confirm (QS_TEST_ASK=Virtual-3:on, test.nix).

def grab(name: str) -> list[str]:
    got = []
    for o in sorted(enabled()):
        p = f"/tmp/stills/{name}-{o}.png"
        user(f"grim -o {o} {p}")
        machine.copy_from_machine(p)
        got.append(p.split("/")[-1])
    return got


try:
    sh(": > /home/tester/.config/niri/glass.kdl")
    sh("install -d -o tester /tmp/stills")
    reset()
    set_rules("extend")
    plug(E1, True)
    until(lambda: enabled() == {B, E1}, 10, "both on")
    time.sleep(2)
    user("qs ipc call control-center open")
    time.sleep(2)
    stills += grab("still-tile")
    ipc("detail", "displays")
    time.sleep(2)
    stills += grab("still-list")
    ipc("detail", f"displays:{E1}")
    time.sleep(2)
    stills += grab("still-page")
    plug(E2, True)
    until(lambda: enabled() == {B, E1, E2}, 10, "three on")
    time.sleep(1)
    ipc("detail", f"displays:{E2}")
    time.sleep(2)
    stills += grab("still-confirm")
    user("qs ipc call control-center close")
except Exception as e:  # noqa: BLE001
    machine.log(f"stills failed: {e}")
    stills.append(f"failed: {e}")
finally:
    restore_rules()
    reset()

# ---- report

(OUT / "quickshell.log").write_text(qs_log())
(OUT / "niri.log").write_text(sh("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=niri.service || true"))
lines = [f"{n:>2} {status:<5} {title} — {note}" for n, status, title, note in results]
lines.append(f"recordings: {', '.join(recorded)}")
lines.append(f"stills: {', '.join(stills)}")
report = "\n".join(lines) + "\n"
(OUT / "results.txt").write_text(report)
print(report)
failed = [r for r in results if r[1] == "FAIL"]
if STRICT and failed:
    raise AssertionError(f"{len(failed)} scenario(s) failed:\n{report}")
