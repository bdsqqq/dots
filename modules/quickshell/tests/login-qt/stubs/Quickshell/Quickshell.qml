pragma Singleton
import QtQml

QtObject {
    property var vars: ({ QS_GREETD_DEFAULT_SESSION: "niri.desktop", QS_GREETD_REMEMBER_LAST_SESSION: "0", QS_GREETD_ENABLE_FINGERPRINT: "1", QS_GREETD_CFG_DIR: "/mock" })
    /** every FileView there is, for the test to answer. */
    property var files: []

    function env(name: string): var { return vars[name] ?? ""; }
}
