import Quickshell

ShellRoot {
    FloatingWindow {
        visible: true
        title: Quickshell.env("EDGE_TITLE") ?? ""
        color: "#c05030"
    }
}
