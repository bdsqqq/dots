// one instance per element of `model`, kept while the element stays.
import QtQml
QtObject {
    id: root
    default property Component delegate
    property var model: []
    property var instances: []
    property bool ready: false
    onModelChanged: if (ready) sync()
    Component.onCompleted: { ready = true; sync() }
    Component.onDestruction: { for (const i of instances) i.destroy() }
    function sync(): void {
        const kept = instances.filter(i => model.indexOf(i.modelData) >= 0)
        for (const i of instances) if (kept.indexOf(i) < 0) i.destroy()
        instances = model.map(m => kept.find(i => i.modelData === m) ?? delegate.createObject(null, { modelData: m }))
    }
}
