pragma Singleton
import QtQml

QtObject {
    property var vars: ({ QS_GREETD_DEFAULT_SESSION: "niri.desktop", QS_GREETD_REMEMBER_LAST_SESSION: "0", QS_GREETD_ENABLE_FINGERPRINT: "1", QS_GREETD_CFG_DIR: "/mock", XDG_DATA_DIRS: "/sw/share:/other/share" })
    /** every FileView there is, for the test to answer. */
    property var files: []
    /** and every FolderListModel. */
    property var folders: []
    /** the codes it was asked to exit with. */
    property var exits: []

    function exit(code: int): void { exits = exits.concat([code]); }

    function env(name: string): var { return vars[name] ?? ""; }
}
