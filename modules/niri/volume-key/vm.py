# real presses of both volume keys in every transform (./vm.nix).
import json
import time

BUTTONS = "/dev/input/by-path/platform-i8042-serio-0-event-kbd"
SWAPPED = {
    "normal": False, "90": True, "180": True, "270": False,
    "flipped": False, "flipped-90": True, "flipped-180": True, "flipped-270": False,
}


def user(cmd: str) -> str:
    return machine.succeed(f"as-user {cmd}")


def volume() -> int:
    return round(float(user("wpctl get-volume @DEFAULT_AUDIO_SINK@").split()[1]) * 100)


def reset(percent: int = 50) -> None:
    user(f"wpctl set-volume @DEFAULT_AUDIO_SINK@ {percent}%")
    assert volume() == percent


def moved(press) -> int:
    """the change one press makes, in percent."""
    reset()
    press()
    time.sleep(0.6)
    return volume() - 50


def turn(transform: str) -> None:
    user(f"niri msg output Virtual-1 transform {transform}")
    want = transform.replace("flipped-", "Flipped").replace("flipped", "Flipped").replace("normal", "Normal")
    got = json.loads(user("niri msg --json outputs"))["Virtual-1"]["logical"]["transform"]
    assert got == want, f"{got} != {want}"


def button(key: str, ms: int = 80):
    return lambda: machine.send_monitor_command(f"sendkey {key} {ms}")


def other(key: str, ms: int = 80):
    return lambda: machine.succeed(f"echo KEY_{key.upper()} {ms} > /run/keyboard")


machine.wait_for_unit("multi-user.target")
machine.wait_until_succeeds("as-user niri msg version", timeout=120)
machine.wait_until_succeeds("as-user wpctl get-volume @DEFAULT_AUDIO_SINK@", timeout=60)
machine.succeed("systemd-run --unit=keyboard python3 /etc/keyboard.py")
machine.wait_until_succeeds("test -p /run/keyboard")
print(machine.succeed(f"cat /sys/class/input/$(basename $(readlink -f {BUTTONS}))/device/name"))
time.sleep(2)

for transform, swapped in SWAPPED.items():
    with subtest(f"{transform}: {'swapped' if swapped else 'plain'}"):
        turn(transform)
        sign = -1 if swapped else 1
        got = {name: moved(press) for name, press in {
            "button up": button("volumeup"),
            "button down": button("volumedown"),
            "short button up": button("volumeup", 10),
            "other up": other("volumeup"),
            "other down": other("volumedown"),
        }.items()}
        print(transform, got)
        assert got == {
            "button up": 5 * sign, "button down": -5 * sign, "short button up": 5 * sign,
            "other up": 5, "other down": -5,
        }, got

with subtest("holding repeats alike, plain and swapped"):
    steps = {}
    for transform in ("normal", "90", "normal", "90"):
        turn(transform)
        reset(0 if transform == "normal" else 100)
        button("volumeup", 1000)()
        time.sleep(1.6)
        steps.setdefault(transform, []).append(volume() if transform == "normal" else 100 - volume())
    print("percent moved in a 1 s hold:", steps)
    assert min(sum(steps.values(), [])) >= 25, steps
    assert abs(sum(steps["normal"]) - sum(steps["90"])) <= 20, steps

with subtest("the panel off: plain"):
    turn("90")
    user("niri msg output Virtual-1 off")
    assert moved(button("volumeup")) == 5
    user("niri msg output Virtual-1 on")
    assert moved(button("volumeup")) == -5

with subtest("nothing stays behind"):
    machine.fail("pgrep -f niri-volume-key")

with subtest("speed"):
    for transform in ("normal", "90"):
        turn(transform)
        print(f"{transform}:\n" + user("python3 /etc/bench.py"))
