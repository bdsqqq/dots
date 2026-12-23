# how loud given tones are in a recording: tone.py <file> <hz…> prints a JSON
# object, hz -> amplitude (1 = full scale), or null without an audio track.
import json
import math
import struct
import subprocess
import sys

RATE = 48000


def loudness(samples, hz):
    """the loudest 100 ms, by Goertzel: a tone heard only for a moment counts."""
    n = RATE // 10
    best = 0.0
    k = 2 * math.cos(2 * math.pi * hz / RATE)
    for at in range(0, len(samples) - n, n):
        a = b = 0.0
        for x in samples[at : at + n]:
            a, b = x + k * a - b, a
        best = max(best, 2 * math.sqrt(max(0.0, a * a + b * b - k * a * b)) / n / 32768)
    return best


path, tones = sys.argv[1], [int(x) for x in sys.argv[2:]]
streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path], capture_output=True, text=True, check=True).stdout.split()
if "audio" not in streams:
    print("null")
else:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a", "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"], capture_output=True, check=True).stdout
    samples = struct.unpack(f"<{len(raw) // 2}h", raw)
    print(json.dumps({str(hz): round(loudness(samples, hz), 4) for hz in tones}))
