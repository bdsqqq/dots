pragma Singleton
import QtQml
QtObject {
    property QtObject applications: QtObject { property var values: [] }
    function byId(id: string): var { return null }
}
