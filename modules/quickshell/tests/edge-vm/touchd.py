#!/usr/bin/env python3
"""a uinput touchscreen, inside the test VM only: never run it on a device, its
niri would get the touches. reads one gesture per line
from a fifo: `slot:x,y@ms` waypoints separated by spaces;
coordinates are 0..1 of the panel's native frame. `slot:up@ms` lifts."""
import fcntl, os, struct, sys, time
W, H, RES = 1920, 1200, 10
EV_SYN, EV_KEY, EV_ABS = 0, 1, 3
def io(t, nr, size): return (1 << 30) | (size << 16) | (ord('U') << 8) | nr
fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
for ev in (EV_KEY, EV_ABS): fcntl.ioctl(fd, io('U', 100, 4), ev)
fcntl.ioctl(fd, io('U', 101, 4), 0x14a)            # BTN_TOUCH
fcntl.ioctl(fd, io('U', 110, 4), 1)                # INPUT_PROP_DIRECT
def absbit(code, hi, res):
    fcntl.ioctl(fd, io('U', 103, 4), code)
    fcntl.ioctl(fd, io('U', 4, 28), struct.pack('Hxx6i', code, 0, 0, hi, 0, 0, res))
for c, hi, res in ((0, W - 1, RES), (1, H - 1, RES), (0x2f, 9, 0), (0x35, W - 1, RES), (0x36, H - 1, RES), (0x39, 65535, 0)):
    absbit(c, hi, res)
fcntl.ioctl(fd, io('U', 3, 92), struct.pack('4H80sI', 3, 0x1234, 0x5678, 1, b'fluid test touchscreen', 0))
fcntl.ioctl(fd, (ord('U') << 8) | 1)
def ev(t, c, v): os.write(fd, struct.pack('qqHHi', 0, 0, t, c, v))
down, tid = {}, 0
def put(slot, p):
    global tid
    ev(EV_ABS, 0x2f, slot)
    if p is None:
        if slot in down:
            ev(EV_ABS, 0x39, -1); del down[slot]
            if not down: ev(EV_KEY, 0x14a, 0)
    else:
        x, y = round(p[0] * (W - 1)), round(p[1] * (H - 1))
        if slot not in down:
            tid += 1; ev(EV_ABS, 0x39, tid)
            if not down: ev(EV_KEY, 0x14a, 1)
        down[slot] = p
        ev(EV_ABS, 0x35, x); ev(EV_ABS, 0x36, y)
        if slot == 0: ev(EV_ABS, 0, x); ev(EV_ABS, 1, y)
    ev(EV_SYN, 0, 0)
def run(line):
    # each waypoint `slot:x,y@ms` moves there over ms, 120 Hz.
    for w in line.split():
        slot, rest = w.split(':'); pos, ms = rest.split('@'); slot, ms = int(slot), float(ms) / 1000
        if pos == 'up':
            time.sleep(ms); put(slot, None); continue
        to = tuple(map(float, pos.split(',')))
        if slot not in down:
            time.sleep(ms); put(slot, to); continue
        a, n = down[slot], max(1, round(ms * 120))
        for i in range(1, n + 1):
            time.sleep(ms / n); put(slot, tuple(a[k] + (to[k] - a[k]) * i / n for k in (0, 1)))
path = sys.argv[1]
if not os.path.exists(path): os.mkfifo(path)
while True:
    with open(path) as f:
        for line in f:
            if line.strip():
                run(line); open(path + '.done', 'a').write(line)
