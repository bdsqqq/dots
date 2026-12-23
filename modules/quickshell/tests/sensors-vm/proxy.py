"""iio-sensor-proxy's D-Bus side with sensors the test sets, for the real
monitor-sensor. like the real one it speaks of a sensor only while claimed, and
lets go of a client that left, and like the handheld's it says 0 lux to the first who
claims the light, and what there is a second later. `org.test.Sensors.Set` is the test's."""
import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

NAME, PATH = "net.hadess.SensorProxy", "/net/hadess/SensorProxy"
PROPS = "org.freedesktop.DBus.Properties"


class Proxy(dbus.service.Object):
    def __init__(self, bus):
        super().__init__(dbus.service.BusName(NAME, bus), PATH)
        self.bus = bus
        self.claims = {"accel": set(), "light": set()}
        self.lux = 100.0
        self.values = {
            "HasAccelerometer": True, "AccelerometerOrientation": "normal", "AccelerometerTilt": "vertical",
            "HasAmbientLight": True, "LightLevelUnit": "lux", "LightLevel": 100.0,
            "HasProximity": False, "ProximityNear": False,
        }

    def hold(self, sensor, sender, on):
        if on:
            self.claims[sensor].add(sender)
            self.bus.watch_name_owner(sender, lambda owner: owner or self.claims[sensor].discard(sender))
        else:
            self.claims[sensor].discard(sender)

    @dbus.service.method(NAME, sender_keyword="who")
    def ClaimAccelerometer(self, who=None): self.hold("accel", who, True)

    @dbus.service.method(NAME, sender_keyword="who")
    def ReleaseAccelerometer(self, who=None): self.hold("accel", who, False)

    @dbus.service.method(NAME, sender_keyword="who")
    def ClaimLight(self, who=None):
        if not self.claims["light"]:
            self.values["LightLevel"] = 0.0
            GLib.timeout_add(1000, self.measured)
        self.hold("light", who, True)

    def measured(self):
        if self.values["LightLevel"] != self.lux:
            self.values["LightLevel"] = self.lux
            self.PropertiesChanged(NAME, {"LightLevel": self.lux}, [])
        return False

    @dbus.service.method(NAME, sender_keyword="who")
    def ReleaseLight(self, who=None): self.hold("light", who, False)

    @dbus.service.method(PROPS, in_signature="ss", out_signature="v")
    def Get(self, _iface, name): return self.values[name]

    @dbus.service.method(PROPS, in_signature="s", out_signature="a{sv}")
    def GetAll(self, _iface): return self.values

    @dbus.service.signal(PROPS, signature="sa{sv}as")
    def PropertiesChanged(self, iface, changed, invalidated): pass

    @dbus.service.method("org.test.Sensors", in_signature="ssd")
    def Set(self, orientation, tilt, lux):
        self.lux = lux
        new = {"AccelerometerOrientation": orientation, "AccelerometerTilt": tilt, "LightLevel": lux}
        claimed = {"AccelerometerOrientation": "accel", "AccelerometerTilt": "accel", "LightLevel": "light"}
        changed = {k: v for k, v in new.items() if self.values[k] != v}
        self.values.update(changed)
        for k, v in changed.items():
            if self.claims[claimed[k]]:
                self.PropertiesChanged(NAME, {k: v}, [])

    @dbus.service.method("org.test.Sensors", out_signature="s")
    def Claims(self): return f"accel={len(self.claims['accel'])} light={len(self.claims['light'])}"


DBusGMainLoop(set_as_default=True)
proxy = Proxy(dbus.SystemBus())
GLib.MainLoop().run()
