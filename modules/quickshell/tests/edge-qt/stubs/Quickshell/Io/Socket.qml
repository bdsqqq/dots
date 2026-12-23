import QtQml
QtObject {
    property string path
    property bool connected
    property QtObject parser
    signal error(var why)
    function write(s: string): void {}
    function flush(): void {}
}
