# usage: cast.py <output> <png>: one picture of a portal screencast. the portal
# (xdg-desktop-portal-gnome) asks niri for it over this D-Bus interface.
import os
import subprocess
import sys

import dbus
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

output, path = sys.argv[1:]
os.environ["GST_PLUGIN_SYSTEM_PATH_1_0"] = open("/etc/gst-plugins").read()
DBusGMainLoop(set_as_default=True)
bus, loop, rc = dbus.SessionBus(), GLib.MainLoop(), []
NAME = "org.gnome.Mutter.ScreenCast"


def get(p, iface):
    return dbus.Interface(bus.get_object(NAME, p), iface)


session = get(get("/org/gnome/Mutter/ScreenCast", NAME).CreateSession(dbus.Dictionary({}, signature="sv")), NAME + ".Session")
stream = get(session.RecordMonitor(output, dbus.Dictionary({}, signature="sv")), NAME + ".Stream")


def added(node):
    p = subprocess.Popen(["gst-launch-1.0", "-q", "pipewiresrc", f"path={node}", "num-buffers=1", "always-copy=true", "!", "videoconvert", "!", "pngenc", "!", "filesink", f"location={path}"])
    GLib.child_watch_add(p.pid, lambda _pid, status: (rc.append(status), loop.quit()))


stream.connect_to_signal("PipeWireStreamAdded", added)
session.Start()
GLib.timeout_add_seconds(25, loop.quit)
loop.run()
sys.exit(0 if rc == [0] else "no picture")
