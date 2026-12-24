# niri's power button (./niri-power-key-monitors-off.patch) on real logind and
# real suspends (s2idle). machine: ../quickshell/tests/displays-vm/test.nix.
# after ./monitors-off-vm.py.
#
# the rule under test: with the monitors off, a press of the power button only
# lights them. with them on, a press suspends, exactly once.
import json

# several monitors, that light together.
machine.execute("for s in /sys/kernel/config/vkms/*/connectors/*/status; do echo 1 > $s; done")
time.sleep(3)


@scenario("monitor power IPC: initial state, reconnect while dark, one event per change")
def _(n):
    def listen(name):
        path = f"/tmp/power-{name}"
        machine.execute(f"as-user timeout 30 niri msg --json event-stream > {path} 2>&1 &")

        def events():
            lines = sh(f"grep MonitorsPowerChanged {path} || true").splitlines()
            return [json.loads(line) for line in lines]

        return events

    on = {"MonitorsPowerChanged": {"on": True}}
    off = {"MonitorsPowerChanged": {"on": False}}
    first = listen("start")
    until(lambda: first() == [on], 5, "initial on")
    dark()
    until(lambda: first() == [on, off], 5, "off event")
    second = listen("dark")
    until(lambda: second() == [off], 5, "initial off")
    msg("power-off-monitors")
    msg("power-on-monitors")
    light()
    until(lambda: first() == [on, off, on] and second() == [off, on], 5, "one wake event each")
    assert slept() == n


@scenario("monitors on: power suspends once")
def _(n):
    power()
    suspends(1, n)
    assert lit()


@scenario("monitors off: power lights them all, no suspend; a later press suspends once")
def _(n):
    before = crtcs().count("1")
    dark()
    power()
    light()
    until(lambda: crtcs().count("1") == before, 3, f"{before} monitors")
    machine.log(f"{before} monitors")
    suspends(0, n)
    assert lit()
    power()
    suspends(1, n)


@scenario("monitors off: power twice, a second apart: lit, then the second suspends")
def _(n):
    dark()
    power()
    light()
    time.sleep(1)
    power()
    suspends(1, n)


@scenario("one press from two devices at once: lit, no suspend")
def _(n):
    dark()
    power()
    power_key()
    light()
    suspends(0, n)


@scenario("power held for 3 s: lit, no suspend")
def _(n):
    dark()
    power_key(3000)
    light()
    suspends(0, n)


@scenario("a touch lights them, so power after it suspends once")
def _(n):
    dark()
    sh("echo '0:0.5,0.5@0 0:up@60' > /tmp/touch")
    light()
    time.sleep(0.5)
    power()
    suspends(1, n)


@scenario("lit by power-on-monitors: power suspends once")
def _(n):
    dark()
    msg("power-on-monitors")
    light()
    power()
    suspends(1, n)


@scenario("an off request sent before the press, handled after it: at most one more press, no suspend")
def _(n):
    dark()
    sh("pkill -STOP -x niri")
    machine.execute("(as-user niri msg action power-off-monitors >/tmp/off.log 2>&1; echo $? >/tmp/off.rc) >/dev/null 2>&1 &")
    time.sleep(1)
    power()
    time.sleep(3)
    sh("pkill -CONT -x niri")
    machine.wait_until_succeeds("test -s /tmp/off.rc", timeout=10)
    time.sleep(1.5)
    # niri may handle the request last, and go dark again.
    if not lit():
        machine.log("the request won")
        power()
    light()
    suspends(0, n)


@scenario("an off request right after the press: dark, and power lights it again")
def _(n):
    dark()
    power()
    msg("power-off-monitors")
    time.sleep(1)
    assert not lit(), "the request was lost"
    power()
    light()
    suspends(0, n)


@scenario("asleep with the monitors off: one press wakes it and lights them")
def _(n):
    dark()
    threading.Timer(12, power).start()
    sh("systemctl suspend")
    time.sleep(14)
    assert slept() == n + 1
    # that press alone, before anything else is tried.
    light()
    suspends(1, n)


@scenario("off and power, ten times: lit each time, no suspend")
def _(n):
    for i in range(10):
        dark()
        power()
        light()
        time.sleep(1.1)
        assert lit(), f"dark again, round {i}"
    suspends(0, n)


finish()
