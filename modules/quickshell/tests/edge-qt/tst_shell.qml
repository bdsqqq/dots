// the real shell.qml offscreen: which of its windows takes a point of the
// output, and touches sent there. ./run.ts runs it.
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
    name: "shell"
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
        const others = () => { for (const g of down) if (g.w === hit.w && g.id !== id) t.stationary(g.id); return t }
        others().press(id, hit.w.contentItem, x - o.x, y - o.y).commit()
        down = down.concat([{ w: hit.w, id: id }])
        const f = { on: hit.name, x: x, y: y }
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

    // ── S1
    function test_closing_lets_go_of_what_is_held() {
        open("controls")
        // the wi-fi disc.
        const f = finger(0, 860 + 64, 58)
        compare(f.on, "control-center")
        ipc("control-center", "close")
        f.up()
        wait(20)
        compare(JSON.stringify(registry.calls), "[]", "a toggle")
        rest()
        open("controls")
        const s = find(panel().contentItem, i => "tickSnapShare" in i && i.visible)
        const p = s.mapToItem(null, s.width * 0.5, s.height / 2)
        const g = finger(1, 860 + p.x, p.y).to(860 + p.x + 80, p.y)
        verify(s.pressed)
        ipc("control-center", "close")
        verify(!s.pressed)
        compare(s.visualValue, 0.5, "back to what stands")
        wait(50)
        g.up()
        compare(JSON.stringify(registry.calls), "[]", "a slider")
        rest()
        // a hold.
        open("controls")
        const h = finger(2, 860 + 64, 58)
        ipc("control-center", "close")
        wait(30)
        open("controls")
        wait(600)
        compare(panel().expanded, "")
        h.up()
        verify(shell.controlCenterOpen)
        // and the keys still reach it.
        ipc("controls", "detail", "wifi")
        rest()
        compare(panel().expanded, "connectivity")
    }
    // ── S2
    function test_the_right_strip_belongs_to_the_game_over_fullscreen() {
        _niri().fullscreen = true
        open("controls")
        compare(at(1277, 400), "control-center")
        _niri().fullscreen = false
        wait(20)
        compare(at(1277, 400), "edge:right")
    }
    function _niri() { return shell.data.find(d => "fullscreen" in d) }
    // ── S3
    function test_the_open_panel_watches_its_quarter_only() {
        open("controls")
        const f = finger(0, 900, 20).to(900, 200)
        verify(!panel().following)
        f.up()
        ipc("edge", "fallback", "top")
        verify(shell.barVisible, "lisgd's to answer")
    }
    // ── S4
    function test_pulls_and_taps_beside_an_open_surface() {
        for (const owner of ["launcher", "center"]) {
            open(owner)
            const f = finger(0, 1100, 4).to(1100, 300)
            compare(f.on, "edge:topRight", owner)
            compare(shell.surfaces.wanted, "controls")
            f.up()
            rest()
            verify(shell.controlCenterOpen && panel().visible, owner)
            ipc("control-center", "close")
            rest()
            open(owner)
            const b = finger(1, 100, 4).to(100, 60)
            compare(b.on, "edge:topLeft", owner)
            b.up()
            verify(shell.barVisible)
            compare(shell.surfaces.wanted, owner, "the bar shares the screen")
            rest()
            compare(tap(640, 10).on, "bar", owner)
            compare(shell.surfaces.wanted, "none", "a tap on the bare bar: " + owner)
            rest()
            open(owner)
            // the clock: its own business.
            compare(tap(1200, 16).on, "bar")
            compare(shell.surfaces.wanted, "controls")
            rest()
            ipc("control-center", "close")
            ipc("bar", "hide")
            rest()
            open(owner)
            for (const x of [100, 1100]) {
                tap(x, 4)
                compare(shell.surfaces.wanted, "none", "a tap on a strip: " + owner)
                rest()
                open(owner)
            }
            ipc("launcher", "close")
            ipc("notifications", "close")
            rest()
        }
        open("controls")
        tap(1277, 400)
        compare(shell.surfaces.wanted, "none")
        rest()
        // the workspaces do their own thing too.
        ipc("bar", "show")
        open("launcher")
        tap(80, 16)
        compare(shell.surfaces.wanted, "none")
        // the launcher's button asks over ipc: nothing is closed under it first.
        open("launcher")
        tap(20, 16)
        compare(Quickshell.launched.length, 1)
        compare(shell.surfaces.wanted, "launcher")
    }
    // the open surface's own strip stays above it.
    function test_the_open_surfaces_own_strip() {
        for (const [owner, name, x, y, dx, dy] of [["center", "edge:right", 1277, 400, -300, 0], ["controls", "edge:topRight", 1100, 4, 0, 300]]) {
            open(owner)
            compare(tap(x, y).on, name)
            compare(shell.surfaces.wanted, owner, "a tap on its margin")
            const f = finger(0, x, y).to(x + dx, y + dy)
            compare(host(owner === "center" ? "notification-center" : "control-center").slide.position, 1)
            f.up()
            ipc("edge", "fallback", owner === "center" ? "right" : "top")
            compare(shell.surfaces.wanted, owner)
            verify(!shell.barVisible, "lisgd's report of it")
            ipc("control-center", "close")
            ipc("notifications", "close")
            rest()
        }
    }
    // ── S5
    function test_a_notice_keeps_its_taps() {
        for (const full of [true, false]) {
            _niri().fullscreen = full
            send()
            wait(400)
            open("controls")
            verify(host("notifications").visible)
            const n = host("notifications"), o = place(n), r = n.hitRects[0]
            const x = o.x + r.x + r.width / 2, y = o.y + r.y + r.height / 2
            compare(at(x, y), "notifications", "fullscreen: " + full + " " + JSON.stringify(r))
            tap(x, y)
            verify(shell.controlCenterOpen)
            tap(600, 400)
            verify(!shell.controlCenterOpen, "beside it is outside")
            rest()
        }
        // a game goes fullscreen under both: the catcher comes up over the notice.
        open("controls")
        _niri().fullscreen = true
        wait(20)
        const n = host("notifications"), o = place(n), r = n.hitRects[0]
        compare(at(o.x + r.x + 20, o.y + r.y + r.height / 2), "notifications", "under the catcher")
        compare(at(600, 400), "outside")
        ipc("control-center", "close")
        rest()
        registry.displaysPrompt = { output: "eDP-1", label: "scale" }
        open("controls")
        compare(at(640, 60), "overlay-host", "the prompt")
    }
    // ── S6
    function test_a_tap_below_the_moving_panel() {
        open("controls")
        const bottom = panel().restBottom
        compare(at(1000, bottom + 6), "control-center")
        tap(1000, bottom + 6)
        verify(!shell.controlCenterOpen, "right under the tiles")
        rest()
        open("controls")
        tap(1000, bottom - 6)
        verify(shell.controlCenterOpen)
        ipc("control-center", "close")
        wait(60)
        ipc("control-center", "open")
        verify(panel().slideY < -20 && panel().slide.usable, "on its way: " + panel().slideY)
        tap(1000, bottom + panel().slideY + 8)
        verify(!shell.controlCenterOpen, "below them as they are now")
        rest()
        // with a card: what its catcher uncovers as it rides up.
        open("controls")
        panel().openDetail("wifi")
        rest()
        ipc("control-center", "close")
        wait(60)
        ipc("control-center", "open")
        verify(panel().slideY < -20 && panel().slide.usable, "on its way: " + panel().slideY)
        compare(panel().expanded, "connectivity")
        tap(1000, 797)
        compare(panel().expanded, "", "the card first")
        verify(shell.controlCenterOpen)
    }
    // ── S7
    function test_holding_a_member_keeps_the_panel() {
        open("controls")
        panel().openGroup()
        rest()
        const layer = panel().expansionLayer
        const disc = find(layer, i => i.label === "wifi" && "holdEnabled" in i)
        const p = disc.mapToItem(null, disc.width / 2, disc.height / 2)
        const f = finger(0, 860 + p.x, p.y)
        tryVerify(() => panel().shownView === "wifi", 1000)
        f.to(860 + p.x, 0, 12)
        compare(panel().slide.position, 1)
        f.up()
        verify(shell.controlCenterOpen)
    }
    // ── S8
    function test_a_shown_detail_is_not_taken_back() {
        ipc("controls", "detail", "displays")
        rest()
        compare(panel().shownView, "displays")
        ipc("control-center", "close")
        wait(90)
        ipc("control-center", "open")
        rest()
        compare(panel().shownView, "displays")
        // one never shown still goes with its panel.
        ipc("control-center", "close")
        rest()
        open("launcher")
        ipc("controls", "detail", "wifi")
        verify(!shell.controlCenterOpen, "waits for the launcher")
        ipc("control-center", "close")
        rest()
        open("controls")
        compare(panel().expanded, "")
    }
    // ── S10
    function test_a_pull_on_the_bar_keeps_the_finger() {
        ipc("bar", "show")
        rest()
        for (const x of [1200, 100]) {
            for (const steps of [3, 12]) {
                const f = finger(0, x, 10).to(x, 49, steps).to(x, 12, steps)
                compare(f.on, "bar")
                compare(host("bar").slide.holder, null)
                f.up()
                verify(shell.barVisible, x + " in " + steps)
                rest()
            }
        }
        finger(1, 1200, 28).to(1200, 2).up()
        verify(!shell.barVisible, "a drag up still closes")
    }
    // ── S11
    function test_the_strips_come_back_as_the_bar_leaves() {
        ipc("bar", "show")
        rest()
        compare(at(1100, 4), "bar")
        ipc("bar", "hide")
        wait(50)
        verify(host("bar").visible, "still leaving")
        compare(at(100, 4), "edge:topLeft")
        const f = finger(0, 1100, 4).to(1100, 260)
        compare(f.on, "edge:topRight")
        f.up()
        verify(shell.controlCenterOpen)
        rest()
        ipc("control-center", "close")
        ipc("bar", "show")
        rest()
        ipc("bar", "hide")
        wait(50)
        finger(1, 100, 4).to(100, 60).up()
        verify(shell.barVisible)
    }
    // ── S12
    function test_bar_hide_ends_its_pull() {
        const f = finger(0, 100, 4).to(100, 40)
        verify(host("bar").visible)
        ipc("bar", "hide")
        f.to(100, 60).up()
        verify(!shell.barVisible)
        ipc("edge", "fallback", "top")
        verify(!shell.barVisible, "nor does lisgd's report of it")
        tryVerify(() => !host("bar").visible)
    }
    // ── S13
    function test_any_second_finger_on_the_bar_ends_a_pull() {
        ipc("bar", "show")
        rest()
        const f = finger(0, 1200, 10).to(1200, 200)
        verify(shell.controlCenterOpen)
        const g = finger(1, 640, 16)
        compare(g.on, "bar")
        verify(!shell.controlCenterOpen)
        f.to(1200, 300).up()
        g.up()
        verify(!shell.controlCenterOpen && shell.barVisible)
    }

    // ── who takes what. `want` is written from the rules, not from the masks.
    function want(x, y, s) {
        const inside = (r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height
        if (s.prompt && inside(s.prompt)) return "overlay-host"
        if (s.notices.some(inside)) return "notifications"
        if (s.bar && y < 32) return "bar"
        if (!s.bar && !s.full && y < 8 && x < 320) return "edge:topLeft"
        if (!s.bar && !s.full && y < 8 && x >= 960) return "edge:topRight"
        const corner = Design.Theme.t.screenCornerRadius
        if (!s.full && x >= 1272 && y >= corner && y < 800 - corner) return "edge:right"
        if (s.owner === "launcher") return "launcher"
        if (s.owner === "center") return "notification-center"
        if (s.owner === "controls") return x >= 860 ? "control-center" : "outside"
        return ""
    }
    function sweep(s, what) {
        const hits = stack()
        for (let y = 1; y < 800; y += y < 48 || y > 780 ? 3 : 13) for (let x = 1; x < 1280; x += x > 1262 || x < 20 ? 3 : 11) {
            const got = hits(x, y).filter(e => e.name !== "corners")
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
    function test_sweep_data() {
        const out = []
        for (const bar of [false, true]) for (const full of [false, true]) for (const notice of [false, true])
            for (const owner of ["none", "controls", "center", "launcher"])
                out.push({ tag: owner + (bar ? " bar" : "") + (full ? " fullscreen" : "") + (notice ? " notice" : ""), bar: bar, full: full, notice: notice, owner: owner })
        return out
    }
    function test_sweep(d) {
        _niri().fullscreen = d.full
        if (d.notice) { send(); wait(400) }
        if (d.bar) ipc("bar", "show")
        rest()
        open(d.owner)
        const state = (prompt) => {
            // where the notices are drawn, their hit rects being ../dnd-qt's.
            const n = host("notifications")
            const shown = d.notice && (d.owner === "none" || d.owner === "controls")
            compare(n.visible, shown)
            if (shown) verify(n.hitRects.length > 0 && n.hitRects[0].height > 20)
            const o = place(n)
            return { bar: d.bar, full: d.full, owner: d.owner, prompt: prompt, notices: shown ? n.hitRects.map(r => ({ x: r.x + o.x, y: Math.max(0, r.y) + o.y, width: r.width, height: r.height + Math.min(0, r.y) })) : [] }
        }
        sweep(state(null), "open")
        registry.displaysPrompt = { output: "eDP-1", label: "scale" }
        wait(30)
        const p = host("overlay-host"), card = p.mask.item
        verify(p.visible && card.width > 300)
        sweep(state({ x: (1280 - p.width) / 2 + card.x, y: card.y, width: card.width, height: card.height }), "prompt")
        registry.displaysPrompt = null
        // nothing that is leaving, or not drawn yet, takes a point.
        if (d.owner === "none") return
        shell.request(d.owner, false)
        const gone = () => { const s = state(null); s.owner = "none"; return s }
        wait(16)
        d.owner = "none"
        d.notice = d.notice && host("notifications").visible
        sweep(gone(), "leaving")
        if (host("bar").visible) {
            ipc("bar", "hide")
            d.bar = false
            sweep(gone(), "the bar leaving")
        }
    }
    function test_nothing_undrawn_takes_a_point() {
        Quickshell.captures = false
        for (const owner of ["controls", "center", "launcher"]) {
            shell.request(owner, true)
            tryVerify(() => !shell.surfaces.settling, 3000)
            sweep({ bar: false, full: false, owner: "none", prompt: null, notices: [] }, owner + " undrawn")
            shell.request(owner, false)
            rest()
        }
        ipc("bar", "show")
        sweep({ bar: false, full: false, owner: "none", prompt: null, notices: [] }, "bar undrawn")
        ipc("bar", "hide")
    }
}
