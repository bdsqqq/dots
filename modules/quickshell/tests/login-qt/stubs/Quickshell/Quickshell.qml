pragma Singleton
import QtQml

QtObject {
    property var vars: ({ QS_GREETD_DEFAULT_SESSION: "niri.desktop", QS_GREETD_REMEMBER_LAST_SESSION: "0", QS_GREETD_ENABLE_FINGERPRINT: "1", QS_GREETD_CFG_DIR: "/mock" })
    /** what a blocking read finds, by path. the rest is missing. */
    property var contents: ({})
    /** every FileView there is, for the test to answer those that don't block. */
    property var files: []
    /** the codes it was asked to exit with. */
    property var exits: []

    function exit(code: int): void { exits = exits.concat([code]); }
    function env(name: string): var { return vars[name] ?? ""; }
}
