// NotificationPopups.qml
// the notification stack: one liquid glass body hanging from the top-right,
// under the bar, with a reverse arc into the top edge on its left and one
// into the right edge under it (docs/MATERIAL.md, bezel bleed). black where it
// meets the bar and the right edge, opening to clear glass down and left, one
// fade across the whole stack, arcs included. the attached top and right are
// grown off the window, so only the exposed outline carries bevel and rim.
//
// the window maps with its first notification and unmaps after the last one
// has left; a snapshot is taken on each map (primitives/GlassBackdrop.qml),
// so a burst shares one frozen frame and the stack can change height over it.
//
// @prop topInset - the bar's height while it shows, else 0: the stack hangs
//   from it, and the bar carries black through `contactSpan` (shell.qml)
// @prop contactSpan - read-only: the stack's width at its top edge, arcs
//   included, while its glass shows; 0 otherwise

import QtQuick
import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import "primitives/FrameLogic.js" as Logic

PanelWindow {
    id: popup

    required screen
    property real topInset: 0
    property int popupWidth: 320
    property int cornerRadius: 8
    property int wmGap: 8

    property int enterDuration: 200
    property int exitDuration: 150

    readonly property var spec: Design.Theme.t.liquidGlass
    readonly property real spill: spec.spill
    // the attached top and right reach this far past the window, like the bar.
    readonly property real overscan: spec.spill
    property int maxHeight: screen.height - topInset - wmGap - cornerRadius - spill

    property list<QtObject> notifications: []
    readonly property int notificationCount: notifications.length
    readonly property bool hasNotifications: notificationCount > 0
    // mapped from the first arrival until the last exit has played out.
    property bool lingering: false
    readonly property bool shown: hasNotifications || lingering
    onHasNotificationsChanged: {
        if (hasNotifications) linger.stop()
        else { lingering = true; linger.restart() }
    }
    Timer {
        id: linger
        interval: popup.exitDuration + 100
        onTriggered: popup.lingering = false
    }

    readonly property real bodyHeight: surface.height
    readonly property real contactSpan: snapshot.revealed && bodyHeight >= 1 ? popupWidth + cornerRadius : 0

    anchors {
        top: true
        right: true
    }
    // hangs from the bar's actual height whether or not it reserves space
    // (over fullscreen it floats; see Bar.qml).
    exclusionMode: ExclusionMode.Ignore
    margins.top: topInset

    // room for the shadow left of and below the glass.
    implicitWidth: spill + cornerRadius + popupWidth
    implicitHeight: Math.max(1, Math.min(surface.height, maxHeight) + cornerRadius + spill)

    visible: shown
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-notifications"

    exclusiveZone: 0

    mask: Region {
        item: snapshot.revealed && popup.hasNotifications ? surface : emptyMask
        // clicks outside the stack's rounded bottom-left corner pass through.
        bottomLeftRadius: popup.cornerRadius
    }

    Item {
        id: emptyMask
        width: 0
        height: 0
    }

    Primitives.GlassBackdrop {
        id: snapshot
        screen: popup.screen
        mapped: popup.visible
        outputOrigin: Qt.point(popup.screen.width - popup.width, popup.topInset)
    }

    component NotifWrapper: QtObject {
        // a Notification, or a stand-in with the same fields (a test harness).
        required property var notification
        property bool removing: false

        // the daemon destroys a closed notification (an action on a
        // nonresident one, a close from the sender): drop its row too, or the
        // stack, its snapshot and the bar's black span stay forever.
        readonly property Connections closedWatch: Connections {
            target: notification
            ignoreUnknownSignals: true
            function onClosed() { remove() }
        }

        function remove(): void {
            if (removing) return
            removing = true
            popup.notifications = popup.notifications.filter(n => n !== this)
        }

        function dismiss(): void {
            if (notification) {
                notification.dismiss()
            }
            destroy()
        }
    }

    // newest first.
    function add(notification): void {
        notification.tracked = true
        const wrapper = wrapperComponent.createObject(popup, { notification: notification })
        popup.notifications = [wrapper, ...popup.notifications]
    }

    // the session's notification daemon; a test harness turns it off and
    // feeds add() instead, leaving the live one alone.
    property bool serve: true
    LazyLoader {
        active: popup.serve
        NotificationServer {
            bodySupported: true
            actionsSupported: true
            imageSupported: true
            onNotification: notification => popup.add(notification)
        }
    }

    Component {
        id: wrapperComponent
        NotifWrapper {}
    }

    Item {
        id: stage
        anchors.fill: parent
        // hidden, not invisible, while the snapshot is taken.
        opacity: snapshot.revealed ? 1 : 0

        // one body: the stack, its two reverse arcs and the attached top and
        // right grown by the overscan, in the painter's group coordinates
        // (top-left at the window's (spill, -overscan)). bezel bleed: black at
        // the bar's seam and the right edge, opening by t^2.5 over the whole
        // stack down (refs/2: the island stays black most of the way) and one
        // bar height in.
        Primitives.LiquidGlass {
            id: glass
            x: 0
            y: -popup.overscan - popup.spill
            width: popup.cornerRadius + popup.popupWidth + popup.overscan + popup.spill * 2
            height: popup.overscan + surface.height + popup.cornerRadius + popup.spill * 2
            visible: surface.height >= 1
            spec: popup.spec
            backdrop: snapshot.texture
            shapes: Logic.hangingStack(popup.popupWidth, surface.height, popup.cornerRadius, popup.overscan)
            tint: ({
                attached: {
                    // the island in refs/2 stays black most of the way and opens
                    // only near the bottom: fade over the whole stack, so light
                    // ink holds over white too.
                    top: Math.max(1, surface.height + popup.cornerRadius),
                    right: Design.Theme.t.barHeight
                },
                overscan: popup.overscan
            })
        }

        Item {
            id: surface
            x: popup.spill + popup.cornerRadius
            y: 0
            width: popupWidth
            height: notificationList.contentHeight > 0 ? Math.min(notificationList.contentHeight - popup.cornerRadius, popup.maxHeight - popup.cornerRadius) : 0
            clip: true

            Behavior on height {
                NumberAnimation {
                    duration: popup.exitDuration
                    easing.type: Easing.OutQuint
                }
            }

            ListView {
                id: notificationList
                anchors.fill: parent
                model: popup.notifications
                spacing: 0
                interactive: false

                delegate: Item {
                    id: delegateWrapper
                    required property QtObject modelData
                    required property int index

                    width: notificationList.width
                    height: notifItem.height
                    opacity: 1
                    x: 0

                    ListView.onRemove: removeAnim.start()

                    SequentialAnimation {
                        id: removeAnim

                        PropertyAction {
                            target: delegateWrapper
                            property: "ListView.delayRemove"
                            value: true
                        }
                        ParallelAnimation {
                            NumberAnimation {
                                target: delegateWrapper
                                property: "opacity"
                                to: 0
                                duration: popup.exitDuration
                                easing.type: Easing.OutQuint
                            }
                            NumberAnimation {
                                target: delegateWrapper
                                property: "x"
                                to: popup.popupWidth
                                duration: popup.exitDuration
                                easing.type: Easing.OutQuint
                            }
                            NumberAnimation {
                                target: delegateWrapper
                                property: "height"
                                to: 0
                                duration: popup.exitDuration
                                easing.type: Easing.OutQuint
                            }
                        }
                        ScriptAction {
                            script: delegateWrapper.modelData.dismiss()
                        }
                        PropertyAction {
                            target: delegateWrapper
                            property: "ListView.delayRemove"
                            value: false
                        }
                    }

                    NotificationItem {
                        id: notifItem
                        notification: delegateWrapper.modelData.notification
                        width: parent.width
                        isLast: delegateWrapper.index === popup.notificationCount - 1

                        onDismissed: delegateWrapper.modelData.remove()
                        onExpired: delegateWrapper.modelData.remove()
                    }
                }

                add: Transition {
                    ParallelAnimation {
                        NumberAnimation {
                            property: "opacity"
                            from: 0
                            to: 1
                            duration: popup.enterDuration
                            easing.type: Easing.OutQuint
                        }
                        NumberAnimation {
                            property: "x"
                            from: popup.popupWidth
                            to: 0
                            duration: popup.enterDuration
                            easing.type: Easing.OutQuint
                        }
                    }
                }

                displaced: Transition {
                    NumberAnimation {
                        property: "y"
                        duration: popup.exitDuration
                        easing.type: Easing.OutQuint
                    }
                }
            }
        }
    }
}
