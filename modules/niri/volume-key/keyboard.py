# a second keyboard: writes one "KEY_… milliseconds" line per press to the
# fifo /run/keyboard, as root.
import os
import time

from evdev import UInput, ecodes

ui = UInput({ecodes.EV_KEY: [ecodes.KEY_A, ecodes.KEY_VOLUMEUP, ecodes.KEY_VOLUMEDOWN]}, name="other keyboard")
os.mkfifo("/run/keyboard")
while True:
    with open("/run/keyboard") as f:
        for line in f:
            key, ms = line.split()
            for value in (1, 0):
                ui.write(ecodes.EV_KEY, ecodes.ecodes[key], value)
                ui.syn()
                if value:
                    time.sleep(int(ms) / 1000)
