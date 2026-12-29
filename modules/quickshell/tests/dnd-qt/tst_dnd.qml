// do not disturb and the popups' clocks and exits, offscreen: moments a
// nested shell can't time. ./run.ts runs it.
import QtQuick
import QtTest
import Quickshell.Services.Notifications

TestCase {
    id: test
    name: "dnd"
    when: windowShown
    width: 100
    height: 100
    visible: true

    Component { id: popupsType; NotificationPopups {} }
    Component { id: historyType; NotificationHistory {} }
    Component {
        id: serverType
        QtObject {
            property QtObject trackedNotifications: QtObject { property var values: [] }
            signal notification(var notification)
        }
    }
    // the server's notification: its closers emit `closed`, as Quickshell's do.
    Component {
        id: noticeType
        QtObject {
            property int id
            property string summary
            property string body
            property string appName: "T"
            property string desktopEntry
            property string appIcon
            property string image
            property var actions: []
            property var hints: ({})
            property int urgency: NotificationUrgency.Normal
            property real expireTimeout: 60000
            property int closes: 0
            signal closed(int reason)
            function close(reason) {
                closes++
                test.server.trackedNotifications.values = test.server.trackedNotifications.values.filter(n => n !== this)
                closed(reason)
            }
            function expire() { close(NotificationCloseReason.Expired) }
            function dismiss() { close(NotificationCloseReason.Dismissed) }
        }
    }

    property var server: null
    property var history: null
    property var popups: null
    property int ids: 0
    function output(quiet) {
        return popupsType.createObject(null, { screen: Qt.application.screens[0], server: server, history: history, quiet: quiet })
    }
    function init() {
        server = serverType.createObject(test)
        history = historyType.createObject(test)
        popups = output(false)
    }
    function cleanup() { popups.destroy(); history.destroy(); server.destroy(); wait(0) }
    function send(name, fields) {
        const n = noticeType.createObject(test, Object.assign({ id: ++ids, summary: name }, fields || {}))
        server.trackedNotifications.values = server.trackedNotifications.values.concat([n])
        history.record(n)
        server.notification(n)
        return n
    }
    function crit(name, fields) { return send(name, Object.assign({ urgency: NotificationUrgency.Critical }, fields || {})) }
    // summaries with a row, newest first.
    function rows(p) { return (p || popups).notifications.map(w => w.notification.summary).join() }
    function entry(n) { return history.entries.find(e => e.id === n.id) }
    function list() { return findChild(popups.contentItem, "notificationList") }
    // red pixels anywhere in the popups' window.
    function painted() {
        const img = grabImage(popups.contentItem)
        for (let y = 0; y < img.height; y += 6) for (let x = 0; x < img.width; x += 6)
            if (img.red(x, y) > 60 && img.green(x, y) < img.red(x, y) / 3) return true
        return false
    }

    function test_a_second_card_widens_the_copy_before_it_paints() {
        send("first")
        const capture = popups.contentItem.children.find(i => "glassColumn" in i)
        tryVerify(() => !!capture.copyBounds, 1200)
        verify(capture.copyBounds.height < 256)
        send("second")
        compare(capture.copyBounds, null, "copy the whole column through growth and exits")
    }

    function test_hushedPausesWhileParked() {
        popups.quiet = true
        const n = send("a", { expireTimeout: 300, image: "file:///x.png", actions: [{ text: "go" }] })
        wait(100)
        popups.mode = "parked"
        wait(500)
        compare(n.closes, 0)
        compare(entry(n).live, n)
        compare(entry(n).image, "file:///x.png")
        popups.mode = "right"
        wait(100)
        compare(n.closes, 0, "it resumes with what was left")
        tryCompare(n, "closes", 1, 300)
        verify(!entry(n).live)
    }
    function test_hushedArrivalWhileParked() {
        popups.quiet = true
        popups.mode = "parked"
        const n = send("a", { expireTimeout: 100 })
        wait(300)
        compare(n.closes, 0)
        popups.mode = "right"
        tryCompare(n, "closes", 1, 300)
    }
    function test_hushedExpiresUnparked() {
        popups.quiet = true
        const n = send("a", { expireTimeout: 100 })
        tryCompare(n, "closes", 1, 300)
        verify(!!entry(n), "the center keeps it")
    }

    function test_updateThenOff_data() {
        return [
            { tag: "body", urgency: NotificationUrgency.Normal, change: n => n.body = "new" },
            { tag: "urgency", urgency: NotificationUrgency.Critical, change: n => { n.body = "new"; n.urgency = NotificationUrgency.Normal } }
        ]
    }
    function test_updateThenOff(d) {
        popups.quiet = true
        const n = send("a", { urgency: d.urgency })
        wait(0)
        d.change(n)
        popups.quiet = false
        compare(rows(), "")
        wait(50)
        compare(rows(), "", "the resync doesn't pop it")
        compare(entry(n).body, "new")
        n.body = "newer"
        compare(rows(), "a", "an update while off does")
    }
    function test_updateThenOn() {
        popups.quiet = true
        const n = send("a")
        popups.quiet = false
        n.body = "new"
        popups.quiet = true
        wait(50)
        compare(rows(), "")
    }
    function test_updateToCritical() {
        popups.quiet = true
        const n = send("a")
        n.body = "new"
        compare(rows(), "")
        n.urgency = NotificationUrgency.Critical
        compare(rows(), "a")
        wait(50)
        compare(rows(), "a")
    }
    function test_updateMovesGroup() {
        popups.quiet = true
        const n = send("a", { desktopEntry: "one" })
        popups.quiet = false
        n.body = "new"
        n.desktopEntry = "two"
        wait(50)
        compare(rows(), "a")
        compare(popups.keys.length, 1)
        compare(popups.keys[0], popups.notifications[0].key)
        verify(popups.keys[0].indexOf("two") >= 0)
    }

    function test_onDuringExit_data() {
        return [
            { tag: "normal", urgency: NotificationUrgency.Normal, stays: false },
            { tag: "critical", urgency: NotificationUrgency.Critical, stays: true }
        ]
    }
    function test_onDuringExit(d) {
        popups.exitDuration = 600
        const n = send("a", { urgency: d.urgency })
        // its first paint can take a little over 400 ms.
        tryVerify(painted, 2000)
        n.dismiss()
        wait(30)
        verify(painted(), "the exit plays")
        popups.quiet = true
        compare(painted(), d.stays)
        popups.quiet = false
        compare(painted(), d.stays, "off again brings nothing back")
        tryCompare(popups, "wrapperCount", 0, 1200)
        tryCompare(popups, "visible", false, 1200)
    }

    // off: as without do not disturb.
    function test_offAppearsPausesExpires() {
        popups.exitDuration = 600
        const n = send("a", { expireTimeout: 1500 })
        compare(rows(), "a")
        verify(popups.visible)
        tryVerify(painted, 1000)
        popups.mode = "parked"
        verify(!popups.visible)
        wait(1600)
        compare(n.closes, 0)
        popups.mode = "right"
        verify(popups.visible)
        tryCompare(n, "closes", 1, 1600)
        const capture = popups.contentItem.children.find(i => "glassColumn" in i)
        compare(popups.wrapperCount, 1, "its exit plays")
        verify(capture.active)
        wait(20)
        verify(painted())
        tryCompare(popups, "wrapperCount", 0, 1200)
        verify(!capture.active, "the empty stack no longer captures")
        tryCompare(popups, "visible", false, 1200)
        verify(!!entry(n))
    }
    function test_offUpdateRestartsClock() {
        const n = send("a", { expireTimeout: 400 })
        wait(250)
        n.body = "new"
        wait(250)
        compare(n.closes, 0)
        compare(rows(), "a")
        tryCompare(n, "closes", 1, 400)
    }

    function test_criticalReplacedByNormal() {
        popups.quiet = true
        const n = crit("a")
        wait(300)
        verify(painted())
        n.summary = "secret"
        n.urgency = NotificationUrgency.Normal
        compare(rows(), "")
        verify(!painted())
        compare(n.closes, 0)
        compare(entry(n).live, n)
    }
    function test_onKeepsActionsAlive() {
        const n = send("a", { actions: [{ text: "go" }] })
        wait(50)
        popups.quiet = true
        compare(rows(), "")
        wait(300)
        compare(n.closes, 0)
        compare(entry(n).live, n)
        compare(entry(n).live.actions.length, 1)
    }
    function test_heldOrder() {
        popups.quiet = null
        send("low"); crit("later"); send("last")
        compare(rows(), "later")
        popups.quiet = false
        compare(popups.notifications.length, 3)
        wait(300)
        const order = popups.keys.map((k, i) => list().itemAtIndex(i)?.modelData.notification.summary)
        compare(order.join(), "last,later,low")
    }
    function test_addedOutput() {
        popups.quiet = true
        send("mute"); crit("c")
        const other = output(true)
        compare(rows(other), "c")
        popups.quiet = false
        other.quiet = false
        compare(rows(other), "c")
        other.destroy()
        wait(0)
    }

    // the center's ×s: `entries` changes once, however many go.
    function test_clearInOnePass_data() {
        return [
            { tag: "all", go: () => history.clearAll(), left: "" },
            { tag: "group", go: () => history.dismissGroup("name:T"), left: "other" }
        ]
    }
    function test_clearInOnePass(d) {
        const gone = [], n = noticeType.createObject(test, { id: ++ids, summary: "snapshot" })
        history.record(n)
        history.detach(n.id)
        for (let i = 0; i < 20; i++) gone.push(send("n" + i))
        const other = send("other", { appName: "U" })
        let changes = 0
        history.entriesChanged.connect(() => changes++)
        d.go()
        compare(changes, 1)
        compare(history.entries.map(e => e.summary).join(), d.left)
        for (const g of gone) compare(g.closes, 1)
        compare(n.closes, 0, "the server is done with it")
        compare(other.closes, d.left ? 0 : 1)
        compare(rows(), d.left)
        d.go()
        compare(changes, 1, "nothing left to clear")
    }
    function test_clearKeepsArrivals() {
        const a = send("a"), b = send("b")
        let late = null
        b.closed.connect(() => { late = send("late") })
        history.clearAll()
        compare(history.entries.map(e => e.summary).join(), "late")
        compare([a.closes, b.closes, late.closes].join(), "1,1,0")
        compare(entry(late).live, late)
        compare(rows(), "late")
    }
    function test_clearUnmutes() {
        popups.quiet = true
        const a = send("a"), b = send("b", { appName: "U" })
        verify(history.isMuted(a.id) && history.isMuted(b.id))
        history.dismissGroup("name:T")
        verify(!history.isMuted(a.id) && history.isMuted(b.id))
        history.clearAll()
        compare(history.kept.muted, "[]")
        compare([a.closes, b.closes].join(), "1,1")
    }
}
