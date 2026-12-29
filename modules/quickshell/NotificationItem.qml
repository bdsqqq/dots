import QtQuick
import QtQuick.Layouts
import QtQuick.Shapes
import Quickshell
import "design" as Design
import "primitives" as Primitives
import "symbols" as Symbols
import "primitives/FrameLogic.js" as Logic

// one notification card's ink (docs/MATERIAL.md, "cards that recede"). the
// stack paints each card's glass (NotificationPopups.qml) at the card's
// transformed place; this draws on it in glassInk. hover, or a press on
// touch, reveals the card's × at its top-left corner and its actions as pills
// in their own row under the text (owner refs 18/19); at rest only the time
// shows. expiry belongs to the notice (NotifWrapper), so scrolling this view
// away and back never restarts the clock.
//
// @prop notification - a Notification, or a stand-in with the same fields
// @prop time - the arrival time to show top right
// @prop groupSize - members of the collapsed group this card fronts (1: none)
// @prop iconActive - whether to load the icon at all (false: hidden, leaving)
// @prop revealed - read-only: whether × and actions show
// @fn settle() - lay it out now, not with the next frame: implicitHeight is final
// @signal dismissed - the × was tapped
// @signal activated - the card's body (not × or an action) was tapped
Item {
    id: root
    objectName: "notificationCard"

    required property var notification
    property string time: ""
    property int groupSize: 1
    property bool iconActive: true
    property var ink: Design.Theme.t.glassInk
    property int padding: Design.Theme.t.space3 + Design.Theme.t.space1
    readonly property var notificationActions: (root.notification && root.notification["actions"]) || []
    // the first few; more would crowd the row (a notice rarely has more).
    property int maxActions: 4
    readonly property var shownActions: Array.prototype.slice.call(notificationActions, 0, maxActions)

    // the app icon on the leading edge (stack.ts iconSource): the notice's
    // image, its appIcon, else its desktop entry's; "" draws none and the
    // text keeps its place.
    readonly property string iconSource: {
        const n = root.notification
        if (!n) return ""
        const entry = n.desktopEntry ? DesktopEntries.byId(n.desktopEntry) : null
        return Logic.iconSource(n.image, n.appIcon, entry ? entry.icon : "", name => Quickshell.iconPath(name, true))
    }
    readonly property int iconSize: 32
    // a notice's own pixels (image-data hints) come from Quickshell's qsimage
    // provider, which wraps the notice's bytes without copying and ignores
    // sourceSize: load it synchronously and uncached, only while the stack
    // keeps the notice alive (NotifWrapper.retain). a huge image is decoded
    // at full size, once per card that shows it.
    readonly property bool ownPixels: iconSource.startsWith("image://qsimage/")
    readonly property bool hasIcon: iconSource !== "" && iconImage.status !== Image.Error

    signal dismissed()
    signal activated()

    // touch has no hover: a press reveals for a while.
    property bool pinned: false
    Timer {
        id: unpin
        interval: 4000
        onTriggered: root.pinned = false
    }
    readonly property bool revealed: enabled && (hover.hovered || pinned)
    // the × and the actions are made on the first reveal: most cards have none.
    property bool wasRevealed: false
    onRevealedChanged: if (revealed) wasRevealed = true

    implicitHeight: contentLayout.implicitHeight + padding * 2
    function settle(): void {
        titleRow.ensurePolished()
        contentLayout.ensurePolished()
    }

    HoverHandler { id: hover }
    TapHandler {
        onPressedChanged: if (pressed) { root.pinned = true; unpin.restart() }
        onTapped: root.activated()
    }

    // the icon: one image drawn as the fill of a rounded shape, no layer or
    // effect per card. files and theme icons are cached and decoded off the
    // gui thread at their size.
    Image {
        id: iconImage
        source: root.iconActive ? root.iconSource : ""
        sourceSize.width: root.iconSize * 2
        sourceSize.height: root.iconSize * 2
        asynchronous: !root.ownPixels
        cache: !root.ownPixels
        fillMode: Image.PreserveAspectCrop
        width: root.iconSize
        height: root.iconSize
        visible: false
    }
    Loader {
        x: root.padding
        // centred on the title line.
        y: root.padding + titleRow.height / 2 - height / 2
        width: root.iconSize
        height: root.iconSize
        active: root.hasIcon && iconImage.status === Image.Ready
        sourceComponent: Shape {
            preferredRendererType: Shape.CurveRenderer
            ShapePath {
                strokeWidth: -1
                fillItem: iconImage
                // the fill maps the texture at its own size: decoded at 2x for
                // fractional scales, drawn back down to the icon's box.
                fillTransform: PlanarTransform.fromScale(root.iconSize / Math.max(1, iconImage.implicitWidth), root.iconSize / Math.max(1, iconImage.implicitHeight))
                PathRectangle { width: root.iconSize; height: root.iconSize; radius: 8 }
            }
        }
    }

    ColumnLayout {
        id: contentLayout
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: root.padding
        anchors.leftMargin: root.padding + (root.hasIcon ? root.iconSize + Design.Theme.t.space2 : 0)
        spacing: 2

        RowLayout {
            id: titleRow
            Layout.fillWidth: true
            spacing: Design.Theme.t.space2

            Primitives.T {
                text: (root.notification && root.notification.summary) || "notification"
                size: "headline"
                ink: root.ink
                elide: Text.ElideRight
                Layout.fillWidth: true
            }
            Primitives.T {
                text: root.time
                size: "caption"
                ink: root.ink
                tone: "muted"
                visible: text.length > 0
            }
        }

        Primitives.T {
            text: (root.notification && root.notification.body) || ""
            ink: root.ink
            tone: "fg"
            wrapMode: Text.WordWrap
            lineHeight: 1.2
            Layout.fillWidth: true
            visible: text.length > 0
            maximumLineCount: 3
            elide: Text.ElideRight
        }

        Primitives.T {
            readonly property string app: (root.notification && root.notification.appName) || ""
            text: root.groupSize > 1 ? (app + (app ? " · " : "") + (root.groupSize - 1) + " more") : app
            size: "caption"
            ink: root.ink
            tone: "muted"
            elide: Text.ElideRight
            Layout.fillWidth: true
            visible: text.length > 0
        }

        // actions: one bounded row of pills under the text, never over it.
        // the row's room is kept whenever there are actions, so a reveal
        // never moves the card; the pills show only while revealed. at most
        // `maxActions`, each at most an equal share of the row, elided.
        Item {
            id: actionRow
            Layout.fillWidth: true
            Layout.topMargin: Design.Theme.t.space1 + 2
            implicitHeight: 26
            visible: root.shownActions.length > 0
            readonly property real spacing: Design.Theme.t.space1 + 2
            readonly property real share: (width - spacing * (root.shownActions.length - 1)) / Math.max(1, root.shownActions.length)

            Loader {
                anchors.right: parent.right
                active: root.wasRevealed
                opacity: root.revealed ? 1 : 0
                visible: opacity > 0.01
                enabled: root.revealed
                Behavior on opacity { NumberAnimation { duration: Design.Theme.t.durationFast } }

                sourceComponent: Row {
                    spacing: actionRow.spacing

                    Repeater {
                        model: root.shownActions

                        Rectangle {
                            id: chip
                            required property var modelData
                            implicitWidth: Math.min(chipText.implicitWidth + Design.Theme.t.space4, actionRow.share)
                            implicitHeight: 26
                            radius: height / 2
                            color: chipMouse.pressed ? Qt.rgba(1, 1, 1, 0.30) : chipMouse.containsMouse ? Qt.rgba(1, 1, 1, 0.24) : Qt.rgba(1, 1, 1, 0.16)
                            border.color: root.ink.line
                            Primitives.T {
                                id: chipText
                                anchors.centerIn: parent
                                width: Math.min(implicitWidth, chip.width - Design.Theme.t.space2)
                                text: chip.modelData.text
                                size: "footnote"
                                ink: root.ink
                                elide: Text.ElideRight
                            }
                            MouseArea {
                                id: chipMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: chip.modelData.invoke()
                            }
                        }
                    }
                }
            }
        }
    }

    // ×, over the card's top-left corner.
    Loader {
        x: -7
        y: -7
        active: root.wasRevealed
        opacity: root.revealed ? 1 : 0
        visible: opacity > 0.01
        enabled: root.revealed
        Behavior on opacity { NumberAnimation { duration: Design.Theme.t.durationFast } }

        sourceComponent: Rectangle {
            implicitWidth: 22
            implicitHeight: 22
            radius: 11
            color: closeMouse.pressed ? Qt.rgba(0.32, 0.32, 0.32, 0.95) : Qt.rgba(0.2, 0.2, 0.2, 0.85)
            border.color: Qt.rgba(1, 1, 1, 0.22)

            Symbols.Symbol {
                anchors.centerIn: parent
                implicitWidth: 10
                implicitHeight: 10
                name: "xmark"
                pointSize: 8
                color: root.ink.fg
            }
            MouseArea {
                id: closeMouse
                anchors.fill: parent
                anchors.margins: -4
                cursorShape: Qt.PointingHandCursor
                onClicked: root.dismissed()
            }
        }
    }
}
