// NotificationPopups.qml
// the notification stack: one liquid glass body hanging from the top-right,
// under the bar, with a reverse arc into the top edge on its left and one
// into the right edge under it (docs/MATERIAL.md, bezel bleed). black where it
// meets the bar and the right edge, opening to clear glass down and left, one
// fade across the whole stack, arcs included. the attached top and right are
// grown off the window, so only the exposed outline carries bevel and rim.
//
// while the control center owns the right (shell.qml, primitives/surfaces.ts)
// the stack floats top left instead: a clear card, 16 below the bar and from
// the side, all corners round, no arcs, no bar contact. while the launcher
// owns focus, or the left slot can't fit, notices park: unmapped, no mask or
// span, expiry paused, the server and the sender-close path still live. the
// shell parks the stack while it moves between slots, so each slot maps on
// its own fresh capture.
//
// the window maps with its first notification and unmaps after the last one
// has left; a snapshot is taken on each map (primitives/GlassBackdrop.qml),
// so a burst shares one frozen frame and the stack can change height over it.
//
// the window keeps clear of exclusive zones (the bar while it reserves, and
// any other top panel that displaces it), so it starts at the bar's actual
// bottom; it spans the output's height below them, so its top on the output
// is screen.height - height (assumes no bottom zones).
//
// @prop topInset - the bar's height while it shows without reserving space
//   (over fullscreen), else 0: the stack hangs from the bar either way, and
//   the bar carries black through `contactSpan` (shell.qml)
// @prop mode - "right" (hanging), "left" (floating) or "parked"; change it
//   only through "parked", never between two mapped slots
// @prop reserve - another surface's bounds on the output (the volume OSD with
//   its shadow) or null: the stack stops short of it where they share columns
// @prop contactSpan - read-only: the stack's width at its top edge, arcs
//   included, while its glass shows; 0 otherwise

import QtQuick
import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Notifications
import "design" as Design
import "primitives" as Primitives
import QtQuick.Effects
import "primitives/FrameLogic.js" as Logic
import "primitives/ScrollEdgeLogic.js" as EdgeLogic

PanelWindow {
    id: popup

    required screen
    property real topInset: 0
    property string mode: "right"
    property var reserve: null
    readonly property bool floating: mode === "left"
    readonly property bool parked: mode === "parked"
    property int popupWidth: 320
    // the floating card: 16 clear of the bar and the side, all corners round.
    readonly property int floatGap: Design.Theme.t.space4
    readonly property int floatRadius: Design.Theme.t.cardRadius
    property int cornerRadius: 8
    property int wmGap: 8

    // rows slide in from and out to the screen edge they sit against.
    readonly property real slideFrom: floating ? -popupWidth : popupWidth
    property int enterDuration: 200
    property int exitDuration: 150

    readonly property var spec: Design.Theme.t.liquidGlass
    readonly property real spill: spec.spill
    // the attached top and right reach this far past the window, like the bar.
    readonly property real overscan: spec.spill
    // the window's top on the output: below every exclusive zone, plus topInset.
    readonly property real originY: screen.height - height
    // the stack's top-left on the output and how far down it may grow.
    readonly property real stackX: floating ? floatGap : screen.width - popupWidth
    readonly property real stackTop: originY + (floating ? floatGap : 0)
    readonly property real stackLimit: floating ? screen.height - floatGap - spill : screen.height - wmGap - cornerRadius - spill
    // a reserve present when the window mapped stays honoured until it remaps:
    // the capture froze it there (primitives/surfaces.ts stackReserve).
    property var reserveAtMap: null
    onVisibleChanged: reserveAtMap = visible ? reserve : null
    readonly property var effectiveReserve: Logic.stackReserve(reserve, reserveAtMap)
    property int maxHeight: Logic.stackMaxHeight(stackX, stackTop, popupWidth, stackLimit, effectiveReserve, wmGap)

    property list<QtObject> notifications: []
    readonly property int notificationCount: notifications.length
    readonly property bool hasNotifications: notificationCount > 0
    // mapped from the first arrival until the last exit has played out.
    property bool lingering: false
    // primitives/surfaces.ts lingerStep: an arrival or parking ends the
    // linger, or a parked stack emptied by its sender remaps empty on release.
    function stepLinger(event: string): void {
        const next = Logic.lingerStep(lingering, event, parked)
        lingering = next.lingering
        if (next.timer === "start") linger.restart()
        else linger.stop()
    }
    onHasNotificationsChanged: stepLinger(hasNotifications ? "arrive" : "empty")
    onParkedChanged: if (parked) stepLinger("park")
    Timer {
        id: linger
        interval: popup.exitDuration + 100
        onTriggered: popup.stepLinger("elapsed")
    }

    readonly property real bodyHeight: surface.height
    readonly property real contactSpan: !floating && snapshot.revealed && bodyHeight >= 1 ? popupWidth + cornerRadius : 0

    // hanging: anchored top right under the bar. floating: anchored top left
    // at the output's corner, the card placed inside with room for its shadow.
    // only ever changes while unmapped (see mode).
    anchors {
        top: true
        bottom: true
        right: !floating
        left: floating
    }
    // below exclusive zones (exclusiveZone 0: respect, reserve nothing), so
    // it follows the bar wherever it is placed; over fullscreen the bar
    // floats instead (Bar.qml), hence topInset.
    margins.top: topInset

    // room for the shadow left of and below the glass (both sides floating).
    // full height below the zones; the mask limits input to the stack.
    implicitWidth: floating ? floatGap + popupWidth + spill : spill + cornerRadius + popupWidth
    implicitHeight: screen.height

    visible: Logic.noticeMapped(notificationCount, lingering, parked)
    color: "transparent"

    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "quickshell-notifications"

    exclusiveZone: 0

    mask: Region {
        item: snapshot.revealed && popup.hasNotifications ? surface : emptyMask
        // clicks outside the stack's rounded corners pass through.
        bottomLeftRadius: popup.floating ? popup.floatRadius : popup.cornerRadius
        topLeftRadius: popup.floating ? popup.floatRadius : 0
        topRightRadius: popup.floating ? popup.floatRadius : 0
        bottomRightRadius: popup.floating ? popup.floatRadius : 0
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
        // moves with the anchors, so the capture and the mask agree.
        outputOrigin: Qt.point(popup.floating ? 0 : popup.screen.width - popup.width, popup.originY)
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
            visible: !popup.floating && surface.height >= 1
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

        // floating: one clear card, no contact, no arcs.
        Primitives.LiquidGlass {
            x: surface.x - popup.spill
            y: surface.y - popup.spill
            width: surface.width + popup.spill * 2
            height: surface.height + popup.spill * 2
            visible: popup.floating && surface.height >= 1
            spec: popup.spec
            backdrop: snapshot.texture
            metrics: ({ topLeft: popup.floatRadius, topRight: popup.floatRadius, bottomRight: popup.floatRadius, bottomLeft: popup.floatRadius, padding: 0, border: 0 })
            tint: "clear"
        }

        Item {
            id: surface
            x: popup.floating ? popup.stackX : popup.spill + popup.cornerRadius
            y: popup.floating ? popup.floatGap : 0
            width: popupWidth
            // hanging, the last row's bottom padding runs into the arc below.
            readonly property real tuck: popup.floating ? 0 : popup.cornerRadius
            height: notificationList.contentHeight > 0 ? Math.min(notificationList.contentHeight - tuck, popup.maxHeight - tuck) : 0
            clip: true

            Behavior on height {
                NumberAnimation {
                    duration: popup.exitDuration
                    easing.type: Easing.OutQuint
                }
            }

            // flicks only on overflow; the body stays put (its height is
            // capped by maxHeight), only rows move. the list runs the tuck
            // past the clip so a stack that fits doesn't count as scrolling.
            ListView {
                id: notificationList
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                // the target height, not the animated one: a growing stack
                // that will fit never reads as scrolled mid-animation.
                height: Math.min(contentHeight, popup.maxHeight)
                objectName: "notificationList"
                model: popup.notifications
                spacing: 0
                interactive: contentHeight > height + 0.5
                boundsBehavior: Flickable.StopAtBounds
                // no header over the list: rows recede at its top (H = 0).
                readonly property real headerBottom: 0

                delegate: Item {
                    id: delegateWrapper
                    required property QtObject modelData
                    required property int index

                    width: notificationList.width
                    height: notifItem.implicitHeight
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
                                to: popup.slideFrom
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

                    // receding (primitives/stack.ts): once this row's
                    // untransformed top passes the header bottom it lifts,
                    // shrinks about its top centre, dims and blurs while the
                    // next row, drawn in front, covers it; its ink is clipped
                    // where it's covered. one transform for the whole row.
                    readonly property real viewY: y - notificationList.contentY
                    readonly property real gap: index < popup.notificationCount - 1 ? notificationList.spacing : 0
                    readonly property var recession: Logic.recede(viewY, height, gap, notificationList.headerBottom)
                    readonly property var span: Logic.visibleSpan(recession, viewY, height, gap)
                    // the scroll edge's strength over what still shows.
                    readonly property real edgeB: EdgeLogic.strengthAt((span.top + span.bottom) / 2, notificationList.height, {
                        hiddenTop: edge.hiddenTop, hiddenBottom: edge.hiddenBottom,
                        bandTop: edge.active ? edge.bandTop : 0, bandBottom: edge.active ? edge.bandBottom : 0
                    })
                    readonly property real blurPx: Logic.rowBlur(recession.blur, edgeB)
                    z: index

                    Item {
                        id: face
                        width: parent.width
                        // covered ink is cut, so nothing shows through the row in front.
                        height: delegateWrapper.recession.resting ? delegateWrapper.height
                            : (delegateWrapper.span.bottom - delegateWrapper.span.top) / delegateWrapper.recession.scale
                        clip: !delegateWrapper.recession.resting
                        visible: !delegateWrapper.recession.retired
                        opacity: delegateWrapper.recession.opacity
                        transform: [
                            Scale {
                                origin.x: face.width / 2
                                origin.y: 0
                                xScale: delegateWrapper.recession.scale
                                yScale: delegateWrapper.recession.scale
                            },
                            Translate { y: delegateWrapper.recession.top - delegateWrapper.viewY }
                        ]
                        layer.enabled: delegateWrapper.blurPx > 0.25
                        layer.effect: MultiEffect {
                            blurEnabled: true
                            blurMax: 16
                            blur: Math.min(1, delegateWrapper.blurPx / 16)
                        }

                        NotificationItem {
                            id: notifItem
                            notification: delegateWrapper.modelData.notification
                            width: face.width
                            isLast: delegateWrapper.index === popup.notificationCount - 1
                            paused: popup.parked
                            // only resting rows take taps; a receding row
                            // never activates under the one covering it.
                            enabled: delegateWrapper.recession.resting

                            onDismissed: delegateWrapper.modelData.remove()
                            onExpired: delegateWrapper.modelData.remove()
                        }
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
                            from: popup.slideFrom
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

            // rows blur and fade past the bare edges while more is hidden
            // there (primitives/ScrollEdge.qml); a stack that fits skips it.
            Primitives.ScrollEdge {
                id: edge
                z: 1
                target: notificationList
                bandTop: 32
                bandBottom: 32
            }
        }
    }
}
