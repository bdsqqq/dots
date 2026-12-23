# endless sine, raw s16 stereo 48 kHz on stdout: tone-gen.py <hz>
import math
import struct
import sys

hz = int(sys.argv[1])
second = b"".join(struct.pack("<hh", v, v) for v in (int(9000 * math.sin(2 * math.pi * hz * i / 48000)) for i in range(48000)))
while True:
    sys.stdout.buffer.write(second)
