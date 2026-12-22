pragma Singleton

// Motion.qml
// how many springs are moving or held right now, counted by
// primitives/Fluid.qml. 0 when idle; `qs ipc call fluid active` reads it.

import QtQuick

QtObject {
    property int active: 0
}
