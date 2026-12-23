# spawn-to-exit time of today's bind and of niri-volume-key, interleaved, with
# the real wpctl; then of the program alone, with a wpctl that is `true`.
import os
import shutil
import statistics
import subprocess
import time

os.makedirs("/tmp/fake", exist_ok=True)
if not os.path.exists("/tmp/fake/wpctl"):
    os.symlink(os.path.realpath(shutil.which("true")), "/tmp/fake/wpctl")
key = shutil.which("niri-volume-key")
fake = {**os.environ, "PATH": "/tmp/fake"}
runs = {
    "wpctl": (["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"], os.environ),
    "niri-volume-key": ([key, "down"], os.environ),
    "true": (["/tmp/fake/wpctl"], fake),
    "niri-volume-key + true": ([key, "down"], fake),
}
took = {name: [] for name in runs}
for _ in range(200):
    for name, (argv, env) in runs.items():
        start = time.perf_counter()
        subprocess.run(argv, env=env, check=False, stdout=subprocess.DEVNULL)
        took[name].append((time.perf_counter() - start) * 1000)
for name, ms in took.items():
    ms.sort()
    print(f"{name}: median {statistics.median(ms):.2f} ms, p95 {ms[189]:.2f} ms, max {ms[-1]:.2f} ms")
