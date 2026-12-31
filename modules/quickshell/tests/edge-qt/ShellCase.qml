// the real shell.qml offscreen: which of its windows takes a point of the
// output, and touches sent there. tst_shell.qml and tst_droplet.qml are cases of it.
//
// the compositor is stood in for by `at`: the windows' own layers, places and
// masks, the last one mapped on top (../edge-vm has the real one).
import QtQuick
import QtTest
import Quickshell
import Quickshell.Wayland
import Quickshell.Services.Notifications
import "design" as Design
import "primitives/FrameLogic.js" as Logic

TestCase {
    id: test
    when: windowShown
    width: 100
    height: 100
    visible: true

    property var shell: null
    property var windows: []
    property int serial: 0
    property int ids: 0
    property var down: []

    Component { id: shellType; Shell {} }
    property Component noticeType: Component {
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
            property real expireTimeout: 600000
            property bool tracked
            property int closes: 0
            signal closed(int reason)
            function close(reason) { closes++; closed(reason) }
            function expire() { close(NotificationCloseReason.Expired) }
            function dismiss() { close(NotificationCloseReason.Dismissed) }
        }
    }

    function init() {
        Quickshell.captures = true
        Quickshell.launched = []
        serial = 0
        shell = shellType.createObject(test)
        const all = []
        for (const v of shell.data) {
            if (!("instances" in v)) continue
            for (const w of v.instances) {
                all.push(w)
                for (const inner of w.data) if (inner && inner.wlr_namespace) all.push(inner)
            }
        }
        // what is mapped from the start: strips after the corners, as niri answers late.
        windows = all.map(w => ({ w: w, name: w.wlr_namespace.replace("quickshell-", "") + (w.zone ? ":" + w.zone : ""), order: w.wlr_namespace === "quickshell-corners" ? 0 : ++serial }))
        // a window that changes layers lands on top of its new one.
        for (const e of windows) {
            const raise = () => { if (e.w.visible) e.order = ++test.serial }
            e.w.visibleChanged.connect(raise)
            e.w.wlr_layerChanged.connect(raise)
        }
        wait(50)
    }
    function cleanup() {
        shell.destroy()
        windows = []
        wait(30)
        compare(Design.Motion.active, 0)
    }

    // ── the output
    function place(w) {
        const m = (side) => w.margins[side] || 0
        const x = w.anchors.left ? m("left") : w.anchors.right ? 1280 - w.width - m("right") : (1280 - w.width) / 2
        return { x: x, y: w.anchors.top ? m("top") : 800 - w.height - m("bottom") }
    }
    function within(region) {
        const p = region.item ? region.item.mapToItem(null, 0, 0) : { x: region.x, y: region.y }
        const left = p.x, top = p.y, right = p.x + (region.item ?? region).width, bottom = p.y + (region.item ?? region).height
        const inner = []
        for (const r of region.regions) inner.push({ on: within(r), adds: r.intersection !== Intersection.Subtract })
        return (x, y) => {
            let on = x >= left && y >= top && x < right && y < bottom
            for (const r of inner) if (r.on(x, y)) on = r.adds
            return on
        }
    }
    // the windows as they are now, top one first: which have (x, y) in their mask.
    function stack() {
        const all = windows.filter(e => e.w.visible).sort((a, b) => b.w.wlr_layer - a.w.wlr_layer || b.order - a.order)
            .map(e => ({ e: e, o: place(e.w), width: e.w.width, height: e.w.height, on: e.w.mask === null ? () => true : within(e.w.mask) }))
        return (x, y) => all.filter(h => {
            const px = x - h.o.x, py = y - h.o.y
            return px >= 0 && py >= 0 && px < h.width && py < h.height && h.on(px, py)
        }).map(h => h.e)
    }
    function under(x, y) { return stack()(x, y) }
    function at(x, y) { return under(x, y)[0]?.name ?? "" }
    function host(name) { return windows.find(e => e.name === name).w }
    // one finger, in the output's coordinates: it stays with the window it landed on.
    function finger(id, x, y) {
        const hit = under(x, y)[0]
        if (!hit) return null
        const o = place(hit.w)
        // one sequence per window: the others down on it stay where they are.
        const t = touchEvent(hit.w.contentItem)
        const others = () => { for (const g of down) if (g.w === hit.w && g.id !== id) t.move(g.id, hit.w.contentItem, g.f.x - o.x, g.f.y - o.y); return t }
        others().press(id, hit.w.contentItem, x - o.x, y - o.y).commit()
        const f = { on: hit.name, x: x, y: y }
        down = down.concat([{ w: hit.w, id: id, f: f }])
        f.to = (nx, ny, steps) => {
            const fx = f.x, fy = f.y
            for (let i = 1; i <= (steps || 8); i++) {
                wait(16)
                f.x = fx + (nx - fx) * i / (steps || 8)
                f.y = fy + (ny - fy) * i / (steps || 8)
                others().move(id, hit.w.contentItem, f.x - o.x, f.y - o.y).commit()
            }
            return f
        }
        f.up = () => {
            down = down.filter(g => g.w !== hit.w || g.id !== id)
            others().release(id, hit.w.contentItem, f.x - o.x, f.y - o.y).commit()
            return f
        }
        return f
    }
    function tap(x, y) { return finger(++ids % 10, x, y)?.up() }
    function ipc(target, fn, arg) {
        const h = shell.data.find(d => d.target === target && typeof d[fn] === "function")
        return arg === undefined ? h[fn]() : h[fn](arg)
    }
    function rest() {
        tryVerify(() => !shell.surfaces.settling, 3000)
        tryCompare(Design.Motion, "active", 0, 3000)
        wait(20)
    }
    function send() {
        const n = noticeType.createObject(shell, { id: ++ids, summary: "n" + ids })
        shell.data.find(d => "trackedNotifications" in d).notification(n)
        return n
    }
    function open(owner) {
        if (owner === "controls") ipc("control-center", "open")
        else if (owner === "center") ipc("notifications", "open")
        else if (owner === "launcher") ipc("launcher", "open")
        rest()
    }
    readonly property var registry: shell ? shell.data.find(d => "calls" in d) : null
    function panel() { return host("control-center") }
    function find(item, is) {
        if (is(item)) return item
        for (let i = 0; i < item.children.length; i++) {
            const got = find(item.children[i], is)
            if (got) return got
        }
        return null
    }

    // ── who takes what. `want` is written from the rules, not from the masks.
    function want(x, y, s) {
        const inside = (r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height
        if (s.prompt && inside(s.prompt)) return "overlay-host"
        if (s.notices.some(inside)) return "notifications"
        // as far down as it is drawn: all 32px at rest.
        if (s.bar && y < (s.shown ?? 32)) return "bar"
        if (!s.bar && !s.full && y < 8 && x < 320) return "edge:topLeft"
        if (!s.bar && !s.full && y < 8) return x >= 960 ? "edge:topRight" : "edge:top"
        const corner = Design.Theme.t.screenCornerRadius
        if (!s.full && x >= 1272 && y >= corner && y < 800 - corner) return "edge:right"
        if (s.owner === "launcher") return "launcher"
        if (s.owner === "center") return "notification-center"
        // the panel's window starts where the bar will end.
        if (s.owner === "controls") return x >= 860 && y >= (s.bar ? 32 : 0) ? "control-center" : "outside"
        return ""
    }
    function sweep(s, what, coarse) {
        const hits = stack(), k = coarse ? 5 : 1
        for (let y = 1; y < 800; y += y < 48 || y > 780 ? 3 : 13 * k) for (let x = 1; x < 1280; x += x > 1262 || x < 20 ? 3 : 11 * k) {
            const got = hits(x, y)
            const names = got.map(e => e.name)
            // on the layer above an app's or a game's own, one and only one.
            const over = s.full ? got : got.filter((e, i) => e.w.wlr_layer === got[0].w.wlr_layer)
            const owner = want(x, y, s)
            if ((names[0] ?? "") !== owner || over.length > 1) {
                fail(what + " at " + x + "," + y + ": " + names.join(" over ") + ", want " + (owner || "the app"))
                return
            }
        }
    }
}
