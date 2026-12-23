# a mouse that drags out an area for slurp, through uinput (root).
import time

from evdev import UInput, ecodes as e

m = UInput({e.EV_KEY: [e.BTN_LEFT], e.EV_REL: [e.REL_X, e.REL_Y]}, name="qs-record-mouse")
time.sleep(1)


def move(x, y, steps=20):
    for _ in range(steps):
        m.write(e.EV_REL, e.REL_X, x)
        m.write(e.EV_REL, e.REL_Y, y)
        m.syn()
        time.sleep(0.01)


move(-200, -200)
move(10, 10)
m.write(e.EV_KEY, e.BTN_LEFT, 1)
m.syn()
move(12, 10)
m.write(e.EV_KEY, e.BTN_LEFT, 0)
m.syn()
time.sleep(0.5)
