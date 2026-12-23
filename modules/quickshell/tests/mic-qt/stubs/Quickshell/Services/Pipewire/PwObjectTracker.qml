import QtQuick

QtObject {
    property var objects: []
    property var held: []
    function take(next) {
        for (const o of next) if (o) o.ref()
        for (const o of held) if (o) o.unref()
        held = next.slice()
    }
    onObjectsChanged: take(objects)
    Component.onDestruction: take([])
}
