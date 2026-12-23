"""a uinput keyboard that presses a key and goes, inside the test VM only."""
import fcntl
import os
import struct
import time

UI = lambda nr, size: (1 << 30) | (size << 16) | (ord("U") << 8) | nr  # noqa: E731
fd = os.open("/dev/uinput", os.O_WRONLY)
fcntl.ioctl(fd, UI(100, 4), 1)  # EV_KEY
for code in (28, 115, 116):
    fcntl.ioctl(fd, UI(101, 4), code)
fcntl.ioctl(fd, UI(3, 92), struct.pack("HHHH80sI", 3, 1, 1, 1, b"plug", 0))
fcntl.ioctl(fd, 0x5501)
time.sleep(0.5)
for kind, code, value in ((1, 115, 1), (0, 0, 0)):  # down, and never up
    os.write(fd, struct.pack("llHHi", 0, 0, kind, code, value))
time.sleep(0.2)
os.close(fd)
