pragma Singleton
import QtQml
QtObject {
    property var devices: ({ values: [] })
    property int backend: 1
    property bool wifiEnabled: true
    property bool wifiHardwareEnabled: true
}
