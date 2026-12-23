# how much later wpctl starts than with a bind that spawns it directly: the
# time from spawn to the first byte a stand-in wpctl writes. not to its exit:
# there the kernel closes the keyboards niri-volume-key asked, which takes
# milliseconds nobody waits for.
# usage: bench.py [niri-volume-key], with NIRI_SOCKET set.
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

key = sys.argv[1] if len(sys.argv) > 1 else shutil.which("niri-volume-key")
with tempfile.TemporaryDirectory() as fake:
    # a script, so a multi-call `echo` still knows its name.
    with open(f"{fake}/wpctl", "w") as f:
        f.write(f"#!{os.path.realpath(shutil.which('sh'))}\necho \"$@\"\n")
    os.chmod(f"{fake}/wpctl", 0o755)
    env = {**os.environ, "PATH": fake}
    runs = {
        "wpctl": [f"{fake}/wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"],
        "niri-volume-key": [key, "down"],
    }
    took = {name: [] for name in runs}
    said = {}
    for _ in range(300):
        for name, argv in runs.items():
            start = time.perf_counter()
            with subprocess.Popen(argv, env=env, stdout=subprocess.PIPE) as child:
                first = child.stdout.read(1)
                took[name].append((time.perf_counter() - start) * 1000)
                said[name] = (first + child.stdout.read()).decode().strip()
            time.sleep(0.005)
for name, ms in took.items():
    ms.sort()
    print(f"{name}: median {statistics.median(ms):.2f} ms, p95 {ms[285]:.2f} ms, max {ms[-1]:.2f} ms ({said[name]})")
