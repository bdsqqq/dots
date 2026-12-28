import Quickshell
import QtQuick

import "design" as Design
import "greetd" as Greet

/**
 * the greeter: LoginScreen.qml, given the real controller and the shell's ink.
 *
 * this host only has one real user, so nothing on screen names or asks for one.
 */
ShellRoot {
    id: root

    readonly property alias auth: controller

    function ensurePrimaryUser() {
        if (!Greet.GreetdState.username) {
            controller.setUsername("bdsqqq")
        }
    }

    Greet.GreetdController {
        id: controller
    }

    FloatingWindow {
        id: greeterWindow

        visible: true
        implicitWidth: 1280
        implicitHeight: 800
        color: Design.Theme.t.bezel
        title: "greeter"

        Component.onCompleted: root.ensurePrimaryUser()

        LoginScreen {
            objectName: "loginScreen"
            anchors.fill: parent
            controller: root.auth
            model: Greet.GreetdState
            ink: Design.Theme.t.bezelForeground
            muted: Design.Theme.t.glassInk.muted
            fontFamily: Design.Theme.t.fontSans
        }

        Connections {
            target: Greet.GreetdState

            function onUsernameChanged() {
                root.ensurePrimaryUser()
            }
        }
    }
}
