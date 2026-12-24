# the shell's panels in recordings and screenshots, on real niri (tty backend,
# vkms) with lgo-z2e's niri.service config: everybody's captures show them, the
# shell's own, which its glass refracts, never do. each window with glass draws
# a magenta marker and can save its backdrop (./mark.py); a green window stands
# for the desktop. any FAIL fails the build, after every scenario ran.
import json
import os
import shlex
import time
from pathlib import Path

OUT = Path(os.environ.get("out", "."))
OUT.mkdir(parents=True, exist_ok=True)
STILLS = "/tmp/stills"
SESSION = "/home/tester/.config/niri/session.kdl"
results: list[tuple[str, str, str]] = []


def sh(cmd: str) -> str:
    return machine.succeed(cmd)


def quiet(cmd: str) -> str:
    return machine.execute(cmd)[1].strip()


def user(cmd: str) -> str:
    return sh("as-user " + cmd)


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
        time.sleep(0.3)
    raise AssertionError(f"timed out after {timeout}s waiting for {what} (last: {last!r})")


def scenario(title: str):
    def wrap(fn):
        machine.log(f"=== {title}")
        try:
            result, note = "PASS", fn() or ""
        except Exception as e:  # noqa: BLE001
            result, note = "FAIL", f"{type(e).__name__}: {e}"
        machine.log(f"=== {result} {note}")
        results.append((result, title, str(note)))
        return fn

    return wrap


def count(*paths: str) -> dict:
    return json.loads(sh("python3 /tmp/t/count.py " + " ".join(shlex.quote(p) for p in paths)))


def keep(path: str) -> None:
    machine.copy_from_machine(path)


def grim(name: str) -> dict:
    path = f"{STILLS}/{name}.png"
    user(f"grim -o Virtual-1 {path}")
    keep(path)
    return count(path)[f"{name}.png"]


def record(name: str, seconds: float, during=None) -> dict:
    """cleanshot-niri's own recording; its last picture, and how many it has."""
    user("cleanshot-niri record-output Virtual-1")
    if during:
        during()
    time.sleep(seconds)
    f = user("cleanshot-niri record-stop").strip()
    n = int(sh(f"ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of csv=p=0 {shlex.quote(f)}").strip().strip(","))
    path = f"{STILLS}/{name}.png"
    sh(f"ffmpeg -nostdin -v error -y -i {shlex.quote('file:' + f)} -vf select='eq(n\\,{n - 1})' -fps_mode passthrough -frames:v 1 {path}")
    keep(path)
    return {**count(path)[f"{name}.png"], "frames": n}


def backdrops(name: str) -> dict:
    """what each mapped window's glass refracts."""
    sh(f"find {STILLS} -name 'backdrop-*' -delete; as-user sh -c 'date +%N > {STILLS}/grab'")
    until(lambda: quiet(f"ls {STILLS}/backdrop-*"), 10, "a backdrop")
    time.sleep(1.5)
    files = quiet(f"ls {STILLS}/backdrop-*").split()
    got = count(*files)
    for f in files:
        to = f"{STILLS}/glass-{name}-{f.rsplit('/', 1)[-1].removeprefix('backdrop-')}"
        sh(f"cp {f} {to}")
        keep(to)
    return got


def shell_log() -> str:
    return quiet("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=quickshell.service")


def pid(unit: str) -> int:
    return int(sh(f"systemctl --user -M tester@ show -p MainPID --value {unit}").strip())


def ticks(pids: list[int], seconds: int = 10, label: str = "") -> list[int]:
    t = "; ".join(f"awk '{{print $14+$15}}' /proc/{p}/stat" for p in pids)
    cmd = f"{t}; sleep {seconds}; {t}"
    if label:
        stamp = "read up rest < /proc/uptime; echo $up"
        cmd = f"{stamp}; {cmd} && {{ {stamp}; }}"
    values = sh(cmd).split()
    if label:
        start, *values, end = values
        machine.log(f"{label} guest uptime {start}–{end}s")
    v = [int(x) for x in values]
    return [b - a for a, b in zip(v, v[len(pids):])]


def ipc(*args: str) -> str:
    return user("qs ipc call " + " ".join(args)).strip()


def center() -> None:
    ipc("control-center", "toggleControlCenter")


def layers() -> list[str]:
    """every mapped layer surface: what else could draw, or ask niri to."""
    return sorted(x["namespace"] for x in json.loads(user("niri msg --json layers")))


def terminal(what: str, app: str = "foot", color: str = "00c000") -> None:
    machine.execute("systemctl stop desktop")
    sh("systemd-run --quiet --collect --unit=desktop -p User=tester -E HOME=/home/tester -E XDG_RUNTIME_DIR=/run/user/1000 "
       "-E WAYLAND_DISPLAY=$(cd /run/user/1000; ls wayland-[0-9] | head -1) -E PATH=/run/current-system/sw/bin -- "
       f"foot -a {app} -o colors-dark.background={color} -o cursor.blink=no sh -c {shlex.quote(what)}")
    time.sleep(2)
    user("niri msg action maximize-column")
    time.sleep(1)


STILL = "printf '\\033[?25l'; sleep 100000"
MOVING = "while :; do date +%N; sleep 0.1; done"
PANELS = {
    "bar": (lambda: ipc("bar", "toggle"), lambda: ipc("bar", "toggle")),
    "control-center": (center, center),
    "record-card": (lambda: ipc("controls", "detail", "record"), center),
    "notification-center": (lambda: ipc("notifications", "toggleCenter"), lambda: ipc("notifications", "toggleCenter")),
    "launcher": (lambda: ipc("launcher", "toggle"), lambda: ipc("launcher", "toggle")),
    "notification": (lambda: user("notify-send -t 15000 Title 'a message'"), lambda: until(lambda: grim("gone")["marker"] == 0, 30, "it expired")),
    "osd": (lambda: ipc("volume", "showOsd"), lambda: None),
}

start_all()
machine.wait_until_succeeds("ls /run/user/1000/niri.wayland-*.sock", timeout=120)
machine.wait_for_unit("quickshell.service", "tester", timeout=120)
sh(f"install -d /tmp/t; install -d -o tester {STILLS}; install -o tester /dev/null {STILLS}/grab")
for helper in ("count.py", "cast.py"):
    machine.copy_from_host(str(Path(HELPERS) / helper), f"/tmp/t/{helper}")
until(lambda: "glass: " in shell_log(), 60, "the glass's first answer")
sh("systemctl --user -M tester@ restart quickshell.service")  # it watches the grab file from its start.
time.sleep(8)
terminal(STILL)
IDLE = layers()


@scenario("niri took the session's config, and the shell knows its panels are recorded")
def _():
    line = [x for x in shell_log().splitlines() if "glass: live" in x][-1]
    assert "from this shell's captures only" in line, line
    assert quiet("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=niri.service | grep -i 'error.*config'") == ""
    return line


@scenario("no panel open: no marker")
def _():
    s = grim("shot-none")
    assert s["marker"] == 0 and s["desktop"] > 1000000, s
    return s


for panel, (show, hide) in PANELS.items():

    @scenario(f"{panel}: in a screenshot and a recording, not in any glass")
    def _():
        show()
        time.sleep(1 if panel == "osd" else 2)
        shot = grim(f"shot-{panel}")
        if panel == "osd":
            show()
        glass = backdrops(panel)
        video = record(f"video-{panel}", 0.5 if panel == "osd" else 2, show if panel == "osd" else None)
        hide()
        time.sleep(1.5)
        assert shot["marker"] > 200 and video["marker"] > 200, (shot, video)
        assert glass and all(g["marker"] == 0 and g["desktop"] > 100000 for g in glass.values()), glass
        return shot, video, glass


def costs(name: str) -> dict:
    """cpu ticks in 10 s of [the shell, niri], and what a recording of that long holds."""
    until(lambda: layers() == IDLE, 60, f"only {IDLE}")
    out = {}
    pids = [pid("quickshell.service"), pid("niri.service")]
    for desktop, run in (("still", STILL), ("moving", MOVING)):
        terminal(run)
        for panel in ("closed", "open"):
            if panel == "open":
                center()
            time.sleep(4)
            # the same surfaces from before the first sample to after the last: a
            # notification that comes or goes costs what this doesn't measure.
            shown = layers()
            extra = {x.removeprefix("quickshell-") for x in shown if x not in IDLE}
            assert len(shown) == len(IDLE) if panel == "closed" else "control-center" in extra and extra <= {"control-center", "outside", "backdrop"}, (panel, shown)

            def boundary(label: str) -> None:
                if desktop == "still":
                    state = quiet("as-user qs ipc call fluid active; as-user niri msg --json layers")
                    machine.log(f"still {name}/{panel}/{label} fluid, layers: {state}")

            def sample(label: str) -> list[int]:
                return ticks(pids, label=f"still {name}/{panel}/{label}" if desktop == "still" else "")

            boundary("before off-1")
            off = [sample("off-1")]
            boundary("between off samples")
            off.append(sample("off-2"))
            boundary("before recording")
            on = []
            v = record(f"cost-{name}-{desktop}-{panel}", 1, lambda: (time.sleep(3), on.extend(sample("on"))))
            boundary("after recording")
            assert layers() == shown, (shown, layers())
            out[f"{desktop}, panel {panel}"] = {"not recording": off, "recording": on, "frames": v["frames"], "marker": v["marker"]}
            if panel == "open":
                center()
                time.sleep(2)
    return out


def cheap(name: str) -> str:
    """over a still desktop nothing draws, with a panel open or not, recorded or not."""
    got = costs(name)
    text = "\n      ".join(f"{k}: {v}" for k, v in got.items())
    for k, v in got.items():
        if k.startswith("still"):
            assert all(shell <= 2 and niri <= 10 for shell, niri in [*v["not recording"], v["recording"]]) and v["frames"] < 40, (
                text + "\n" + quiet("journalctl -q --no-pager -o short-monotonic _SYSTEMD_USER_UNIT=quickshell.service _SYSTEMD_USER_UNIT=niri.service")
            )
        assert (v["marker"] > 200) == (k.endswith("open") and name != "old"), text
    assert ipc("fluid", "active") == "0"
    return text


@scenario("a window protected from screencasts: not in a cast, nor through any glass")
def _():
    terminal(STILL, "secret", "0000d0")
    center()
    time.sleep(2)
    try:
        shot, glass = grim("shot-secret"), backdrops("secret")
        video = record("video-secret", 2)
        user(f"python3 /tmp/t/cast.py Virtual-1 {STILLS}/cast.png")
        keep(f"{STILLS}/cast.png")
        cast = count(f"{STILLS}/cast.png")["cast.png"]
    finally:
        center()
        terminal(STILL)
    # niri protects it from casts only: it is on the screenshot, around the panel.
    assert shot["secret"] > 100000 and shot["marker"] > 200 and video["marker"] > 200, (shot, video)
    assert cast["marker"] > 200 and cast["secret"] == 0, cast
    assert glass and all(g["secret"] == 0 and g["marker"] == 0 for g in glass.values()), glass
    return shot, video, cast, glass


@scenario("the screenshot UI shows the bar; its glass resumes without the bar after Escape")
def _():
    PANELS["bar"][0]()
    time.sleep(2)
    try:
        before = backdrops("before-ui")
        assert before and all(g["marker"] == 0 and g["desktop"] > 100000 for g in before.values()), before
        user("niri msg action screenshot")
        try:
            time.sleep(2)
            # niri draws a snapshot instead of the layers, so Qt's grabToImage
            # cannot count on frame callbacks here. egl_block_out_from_self_capture
            # checks the UI's separate self-capture texture inside niri.
            shot = grim("shot-ui")
            assert shot["dim"] > 200, shot
        finally:
            machine.send_key("esc")
        time.sleep(1)
        assert grim("shot-ui-closed")["desktop"] > shot["desktop"], "the UI wasn't open"
        # Blue pixels (count.py's 'secret'), but a normal, unprotected foot.
        # The same mapped bar must pick up new content, not its pre-UI frame.
        terminal(STILL, color="0000d0")
        glass = backdrops("after-ui")
        assert glass and all(g["dim"] == 0 and g["secret"] > 100000 for g in glass.values()), glass
        return shot, glass
    finally:
        PANELS["bar"][1]()
        terminal(STILL)


@scenario("cost with the panels recorded")
def _():
    return cheap("self")


@scenario("two shells with their panels open: neither feeds the other")
def _():
    terminal(STILL)
    sh("systemd-run --quiet --collect --unit=second -p User=tester -E HOME=/home/tester -E XDG_RUNTIME_DIR=/run/user/1000 "
       "-E WAYLAND_DISPLAY=$(cd /run/user/1000; ls wayland-[0-9] | head -1) -E NIRI_SOCKET=$(ls /run/user/1000/niri.*.sock | head -1) "
       "-E QT_QPA_PLATFORM=wayland -E PATH=/run/current-system/sw/bin -- qs -p /home/tester/.config/quickshell-second")
    time.sleep(10)
    try:
        center()
        user("qs -p /home/tester/.config/quickshell-second ipc call control-center toggleControlCenter")
        time.sleep(5)
        second = int(sh("systemctl show -p MainPID --value second").strip())
        t = ticks([pid("quickshell.service"), second, pid("niri.service")])
        shot, glass = grim("shot-two-shells"), backdrops("two-shells")
        center()
        assert t[0] <= 2 and t[1] <= 2, t
        assert len(glass) >= 4 and all(g["marker"] == 0 and g["desktop"] > 100000 for g in glass.values()), glass
        return t, shot, glass
    finally:
        machine.execute("systemctl stop second")
        time.sleep(2)


@scenario("editing config.kdl keeps the glass live and the panels recorded")
def _():
    before = shell_log().count("glass: ")
    sh("echo '// edited' >> /home/tester/.config/niri/config.kdl")
    until(lambda: shell_log().count("reloaded, reprobing") >= 1, 15, "the reload")
    time.sleep(3)
    new = shell_log().split("glass: ")[before + 1:]
    assert not any(x.startswith("frozen") for x in new), new
    center()
    time.sleep(2)
    s, glass = grim("shot-after-edit"), backdrops("after-edit")
    center()
    time.sleep(2)
    assert s["marker"] > 200 and all(g["marker"] == 0 for g in glass.values()), (s, glass)
    return new


@scenario("without the session's rule (a niri from before): as today")
def _():
    sh(f"cp {SESSION} /tmp/session.kdl; sed -i '/^layer-rule/,$d' {SESSION}")
    time.sleep(5)
    s = grim("shot-old")
    assert s["marker"] == 0, s
    PANELS["record-card"][0]()
    time.sleep(2)
    old = record("video-old", 1)
    glass = backdrops("old")
    center()
    time.sleep(2)
    assert old["marker"] == 0 and all(g["marker"] == 0 and g["desktop"] > 100000 for g in glass.values()), (old, glass)
    assert not [x for x in shell_log().split("glass: ")[-2:] if x.startswith("frozen")], shell_log().split("glass: ")[-2:]
    return s, old, glass


@scenario("cost as today, for comparison")
def _():
    return cheap("old")


@scenario("cost with the panels recorded, again")
def _():
    sh(f"cat /tmp/session.kdl > {SESSION}")
    time.sleep(5)
    return cheap("self-again")


@scenario("a session config that is wrong or gone: the user's own config, not niri's defaults")
def _():
    out = []
    for broken in (f"echo 'no-such-setting' >> {SESSION}", f"mv {SESSION} /tmp/gone.kdl"):
        sh(broken)
        # a real logout and login: greetd's first session is once per boot.
        old = pid("niri.service")
        sh("systemctl --user -M tester@ stop niri.service")
        time.sleep(3)
        sh("rm -f /run/greetd.run; systemctl restart greetd")
        until(lambda: pid("niri.service") not in (0, old), 90, "the next niri")
        current = pid("niri.service")
        # The outgoing shell also logs a glass verdict when its event stream dies.
        expected = f"glass: live backdrop (niri {current} (/home/tester/.config/niri/config.kdl)"
        until(lambda: expected in shell_log(), 90, "live glass on the new niri's home config")
        env = sh(f"tr '\\0' '\\n' < /proc/{current}/environ")
        assert "NIRI_CONFIG=" not in env
        line = [x for x in shell_log().splitlines() if "glass: " in x][-1]
        assert expected in line and "captures only" not in line, line
        out.append(line)
    return out


text = shell_log()
bad = [x for x in text.splitlines() if "launcher/Launcher.qml" not in x and "overlays/OsdVolume.qml" not in x and any(k in x for k in ("Failed to load", "is not a type", "Binding loop", "ReferenceError", "TypeError"))]
results.append(("FAIL" if bad else "PASS", "the shell's log", "; ".join(bad[:5]) or f"Configuration Loaded x{text.count('Configuration Loaded')}"))
report = "\n".join(f"{r}  {t}\n      {n}" for r, t, n in results) + "\n"
(OUT / "results.txt").write_text(report)
(OUT / "quickshell.log").write_text(text)
(OUT / "niri.log").write_text(quiet("journalctl -q --no-pager -o cat _SYSTEMD_USER_UNIT=niri.service"))
print(report)
failed = [t for r, t, _ in results if r == "FAIL"]
assert not (STRICT and failed), failed
