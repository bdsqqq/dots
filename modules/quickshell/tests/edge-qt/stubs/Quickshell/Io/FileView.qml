import QtQml
QtObject {
    property string path
    property bool blockLoading
    property bool blockWrites
    property bool atomicWrites
    property bool watchChanges
    property bool printErrors
    signal loaded()
    signal loadFailed()
    signal fileChanged()
    function reload(): void {}
    function text(): string { return "" }
    function setText(t: string): void {}
    signal saved()
    signal saveFailed(int error)
}
