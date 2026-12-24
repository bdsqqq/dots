# niri's wake prompt (./niri-wake-prompt.patch) on real logind and real suspends
# (s2idle). machine: ../quickshell/tests/displays-vm/test.nix, after
# ./monitors-off-vm.py.
#
# the rules under test: with the monitors off, one press of the power button
# lights the desktop, whatever came before it; a touch or a volume button only
# asks; and none of it suspends, turns the volume or reaches anything else.
import base64
import json
import random

CONFIG = sh("readlink -f /home/tester/.config/niri/config.kdl").strip()
CIRCLE = "0:0.5,0.5@0 0:up@60"


def volume() -> int:
    """volume presses niri has acted on (its bind writes a line each)."""
    return int(sh("(cat /tmp/volume 2>/dev/null || true) | wc -l"))


def heard(count: int, why: str) -> None:
    """the bind's process takes a moment."""
    until(lambda: volume() == count, 3, why)


def touch(line: str = CIRCLE) -> None:
    sh(f"echo '{line}' > /tmp/touch")
    time.sleep(0.15)


def key(name: str, ms: int = 60) -> None:
    machine.send_monitor_command(f"sendkey {name} {ms}")
    time.sleep(0.2)


def look() -> tuple[str, str]:
    """what the built-in shows: dark, prompt or desktop. the prompt is grey on
    black, the VM's desktop is not."""
    if not lit():
        return "dark", ""
    sh("as-user grim -o Virtual-1 -t ppm /tmp/look.ppm")
    # a corner and an edge, away from the circle.
    px = sh("python3 -c \"d=open('/tmp/look.ppm','rb').read()[-1920*1200*3:];print(sum(d[:1920*30*3])+sum(d[-1920*30*3:]))\"")
    return ("prompt" if int(px) == 0 else "desktop"), px.strip()


def shows(what: str, within: float = 3) -> None:
    until(lambda: look()[0] == what, within, what)


def still(name: str) -> None:
    sh("as-user grim -o Virtual-1 /tmp/still.png")
    (OUT / f"{name}.png").write_bytes(base64.b64decode(machine.execute("base64 -w0 /tmp/still.png")[1]))


def ask() -> None:
    dark()
    touch()
    shows("prompt")


def raw_touches() -> int:
    """touchscreen events another reader of the device got (what lisgd is)."""
    time.sleep(0.3)
    return int(sh("stat -c %s /tmp/raw"))


sh(f"sed -i 's|^binds {{|input {{ wake-prompt-output \"Virtual-1\"; }}\\nbinds {{\\n    XF86AudioRaiseVolume {{ spawn \"sh\" \"-c\" \"echo up >> /tmp/volume\"; }}\\n    XF86AudioLowerVolume {{ spawn \"sh\" \"-c\" \"echo down >> /tmp/volume\"; }}|' {CONFIG}")
sh("grep -q wake-prompt-output " + CONFIG)
node = sh("grep -l 'fluid test touchscreen' /sys/class/input/event*/device/name | head -1 | cut -d/ -f5").strip()
machine.execute(f"cat /dev/input/{node} > /tmp/raw 2>/dev/null &")
time.sleep(2)


@scenario("IPC replays desktop power on connect, stays off through the prompt, and reports each change once")
def _(n):
    def listen(name):
        path = f"/tmp/power-{name}"
        machine.execute(f"as-user timeout 40 niri msg --json event-stream > {path} 2>&1 &")

        def events():
            lines = sh(f"grep MonitorsPowerChanged {path} || true").splitlines()
            return [json.loads(line) for line in lines]

        return events

    on = {"MonitorsPowerChanged": {"on": True}}
    off = {"MonitorsPowerChanged": {"on": False}}
    first = listen("start")
    until(lambda: first() == [on], 5, "initial desktop")
    dark()
    until(lambda: first() == [on, off], 3, "desktop off")
    touch()
    shows("prompt")
    second = listen("prompt")
    until(lambda: second() == [off], 3, "reconnect during prompt")
    assert first() == [on, off]
    for _ in range(3):
        key("volumeup")
    shows("desktop")
    msg("power-on-monitors")
    third = listen("desktop")
    until(lambda: third() == [on], 3, "reconnect after waking")
    assert first() == [on, off, on]
    assert second() == [off, on]


@scenario("volume: a prompt; another button starts over; three presses light it; none turn the volume")
def _(n):
    sh("rm -f /tmp/volume")
    key("volumeup")
    heard(1, "the bind to work")
    sh("rm /tmp/volume")
    dark()
    key("volumeup")
    shows("prompt")
    still("prompt")
    key("volumeup")
    key("volumeup")
    key("volumedown")
    key("volumedown")
    still("volume")
    assert look()[0] == "prompt", "another button did not start over"
    key("volumedown")
    shows("desktop")
    assert volume() == 0
    time.sleep(0.5)
    assert volume() == 0, "a press reached the bind"
    key("volumeup")
    heard(1, "the bind to work after")
    suspends(0, n)


@scenario("touch: taps outside, swipes and motion don't count; three taps light it")
def _(n):
    ask()
    for _ in range(3):
        touch("0:0.05,0.05@0 0:up@60")
    touch("0:0.5,0.5@0 0:0.5,0.05@100 0:up@10")
    assert look()[0] == "prompt"
    for _ in range(3):
        touch()
    still("after")
    shows("desktop")
    suspends(0, n)


@scenario("nobody answers: dark again within 6 s, twice; then power lights it")
def _(n):
    for _ in range(2):
        ask()
        time.sleep(1)
        until(lambda: not lit(), 5, "dark again")
    power()
    shows("desktop")
    suspends(0, n)


@scenario("a held volume button is one press, and stops when the monitors go off")
def _(n):
    machine.send_monitor_command("sendkey volumeup 6000")
    time.sleep(1.5)
    dark()
    had = volume()
    assert had > 1, "it did not repeat"
    time.sleep(1)
    assert volume() == had, "it kept repeating in the dark"
    time.sleep(6)
    assert not lit()
    machine.send_monitor_command("sendkey volumeup 3000")
    shows("prompt")
    until(lambda: not lit(), 7, "dark again")
    assert volume() == had
    power()
    shows("desktop")
    suspends(0, n)
    sh("rm -f /tmp/volume")


for wait in (0, 0.3, 2, 4.8, 4.9, 5, 5.1, 5.2):

    @scenario(f"power {wait} s into the prompt: the desktop, no suspend")
    def _(n, wait=wait):
        dark()
        touch()
        time.sleep(wait)
        power()
        shows("desktop")
        time.sleep(6)
        assert look()[0] == "desktop", "it did not stay"
        suspends(0, n)


@scenario("power from the prompt, then later: lit, then suspends once")
def _(n):
    ask()
    power()
    shows("desktop")
    suspends(0, n)
    power()
    suspends(1, n)


MOUSE = """
import fcntl, os, struct, time
fd = os.open("/dev/uinput", os.O_WRONLY)
io = lambda nr, arg: fcntl.ioctl(fd, 1 << 30 | 4 << 16 | ord("U") << 8 | nr, arg)
io(100, 1); io(100, 2); io(101, 0x110); io(102, 0); io(102, 1)
fcntl.ioctl(fd, 1 << 30 | 92 << 16 | ord("U") << 8 | 3, struct.pack("4H80sI", 3, 1, 2, 1, b"wake test mouse", 0))
fcntl.ioctl(fd, ord("U") << 8 | 1)
while True:
    open("/tmp/mouse").read()
    for t, c, v in ((2, 0, 9), (0, 0, 0)):
        os.write(fd, struct.pack("qqHHi", 0, 0, t, c, v))
"""
sh(f"echo {base64.b64encode(MOUSE.encode()).decode()} | base64 -d > /tmp/mouse.py; mkfifo /tmp/mouse")
machine.execute("python3 /tmp/mouse.py >/tmp/mouse.log 2>&1 &")
time.sleep(2)

for what, act in (("another key", lambda: key("shift")), ("the mouse", lambda: sh("echo > /tmp/mouse"))):

    @scenario(f"{what} lights the desktop at once, from the dark and the prompt")
    def _(n, act=act):
        dark()
        act()
        shows("desktop")
        ask()
        act()
        shows("desktop")
        suspends(0, n)


@scenario("off and on over IPC during the prompt")
def _(n):
    ask()
    msg("power-off-monitors")
    until(lambda: not lit(), 2, "dark")
    touch()
    shows("prompt")
    msg("power-on-monitors")
    shows("desktop")
    time.sleep(6)
    assert look()[0] == "desktop", "the prompt's timeout outlived it"
    suspends(0, n)


@scenario("another reader of the touchscreen gets nothing in the dark and at the prompt, all after")
def _(n):
    def leaks(act) -> int:
        had = raw_touches()
        act()
        return raw_touches() - had

    swipe = lambda: touch("0:0.99,0.5@0 0:0.5,0.5@200 0:up@10")
    assert leaks(swipe) > 0, "the reader does not work"
    dark()
    opening = leaks(swipe)
    shows("prompt")
    during = leaks(swipe)
    until(lambda: not lit(), 7, "dark again")
    again = leaks(swipe)
    shows("prompt")
    assert (opening, during, again) == (0, 0, 0), f"it saw bytes of a swipe: opening {opening}, during {during}, again {again}"
    power()
    shows("desktop")
    assert leaks(swipe) > 0, "it was not given back"
    suspends(0, n)


@scenario("asleep from the prompt: one press wakes it, lit")
def _(n):
    ask()
    threading.Timer(12, power).start()
    sh("systemctl suspend")
    time.sleep(14)
    assert slept() == n + 1
    # that press alone, before anything else is tried.
    shows("desktop", 5)
    suspends(1, n)


@scenario("the built-in off beside a TV: a volume button lights the desktop, as without the prompt")
def _(n):
    c2 = "/sys/kernel/config/vkms/qs/connectors/c2/status"
    sh(f"echo 1 > {c2}")
    time.sleep(3)
    sh("as-user niri msg output Virtual-1 off; rm -f /tmp/volume")
    try:
        time.sleep(1)
        dark()
        key("volumeup")
        until(lit, 3, "lit")
        time.sleep(6)
        assert lit(), "it went dark again"
        heard(1, "the press, which is not swallowed")
    finally:
        machine.execute("as-user niri msg output Virtual-1 on")
        machine.execute(f"echo 2 > {c2}; rm -f /tmp/volume")
        time.sleep(3)
    suspends(0, n)


# whatever happened before it, one press of power ends in the desktop.
ACTS = {
    "volume up": lambda: key("volumeup"),
    "volume down": lambda: key("volumedown"),
    "tap": touch,
    "swipe": lambda: touch("0:0.5,0.99@0 0:0.5,0.3@200 0:up@10"),
    "off": lambda: msg("power-off-monitors"),
}
for seed in range(10):
    rng = random.Random(seed)
    acts = [(rng.choice(sorted(ACTS)), round(rng.random() * 3, 1)) for _ in range(rng.randint(2, 7))]

    @scenario(f"random {seed}: {acts}, power")
    def _(n, acts=acts):
        dark()
        for name, wait in acts:
            ACTS[name]()
            time.sleep(wait)
        if look()[0] != "desktop":
            power()
        shows("desktop")
        suspends(0, n)


finish()
