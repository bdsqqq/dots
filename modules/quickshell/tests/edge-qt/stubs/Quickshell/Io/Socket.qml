import QtQml
QtObject {
    objectName: requests[0] ?? ""
    property string path
    property bool connected
    property QtObject parser
    signal error(var why)
    property var requests: []
    function write(s: string): void { requests = requests.concat([s]) }
    function flush(): void {}
}
