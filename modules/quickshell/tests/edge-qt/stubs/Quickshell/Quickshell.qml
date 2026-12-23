pragma Singleton
import QtQml
QtObject {
    property var launched: []
    function env(name: string): var { return "" }
    function shellPath(path: string): string { return path }
    function execDetached(command: var): void { launched = launched.concat([command]) }
}
