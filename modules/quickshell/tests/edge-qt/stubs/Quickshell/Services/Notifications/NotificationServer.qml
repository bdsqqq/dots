import QtQml
QtObject {
    property bool bodySupported
    property bool actionsSupported
    property bool imageSupported
    property QtObject trackedNotifications: QtObject { property var values: [] }
    signal notification(var notification)
}
