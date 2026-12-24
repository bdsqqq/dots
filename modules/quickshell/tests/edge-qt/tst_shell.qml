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
    // ── a drag moves the layer it lands on, whatever is under it.
    function test_a_drag_on_a_notice_or_the_prompt_leaves_the_panel() {
        send()
        wait(400)
        open("controls")
        const still = (what) => {
            compare(panel().slideY + 0, 0, what)
            compare(panel().slide.holder, null, what)
            verify(shell.controlCenterOpen, what)
        }
        const n = host("notifications"), o = place(n), r = n.hitRects[0]
        const x = o.x + r.x + r.width / 2, y = o.y + r.y + r.height / 2
        const f = finger(0, x, y).to(x, y - 60).to(x + 200, y - 60)
        compare(f.on, "notifications")
        still("a notice")
        f.up()
        still("a notice, let go")
        const p = prompt()
        const g = finger(1, p.x + 20, p.y + p.height / 2).to(1000, 300).to(1000, 20)
        compare(g.on, "overlay-host")
        still("the prompt")
        g.up()
        still("the prompt, let go")
    }
    // the keep / revert question over a stack: it takes its taps, nothing under it goes.
    function test_the_prompt_over_a_stack() {
        registry.displaysList = [{ output: "eDP-1", label: "built-in", builtin: true, enabled: true, brightness: null, detail: "" }]
        ipc("controls", "detail", "displays")
        rest()
        compare(panel().topView, "displays")
        panel().push("displays:eDP-1")
        rest()
        const p = prompt()
        compare(panel().wlr_keyboardFocus, WlrKeyboardFocus.OnDemand)
        const g = finger(0, p.x + 20, p.y + p.height / 2).to(p.x + 20, p.y + 200)
        compare(g.on, "overlay-host")
        g.up()
        const layers = panel().cards.layers
        compare(layers.length, 2)
        for (const l of layers) verify(l.shown && l.sheet.still && l.progress === 1)
        // beside it, the top card's.
        tap(1000, 790)
        compare(panel().topView, "displays")
        registry.displaysPrompt = null
        rest()
        verify(shell.controlCenterOpen)
        compare(panel().topView, "displays")
        compare(panel().wlr_keyboardFocus, WlrKeyboardFocus.Exclusive)
    }
    // a group opens in its list, not over it: a drag on its cards is the column's.
    function test_a_drag_on_an_expanded_group_is_the_centers() {
        send(); send(); send()
        wait(400)
        open("center")
        const c = host("notification-center")
        c.setExpanded(c.slots[0].key, true)
        wait(300)
        verify(c.slots[0].header)
        const f = finger(0, 1100, 200).to(1160, 200)
        compare(f.on, "notification-center")
        verify(c.slide.offset > 30, "the column: " + c.slide.offset)
        wait(100)
        f.up()
        rest()
        verify(shell.centerOpen)
        verify(c.slots[0].header, "still open")
    }
    // a key doesn't animate, a tap does; the shell says which it was.
    function test_who_asked() {
        for (const [target, name] of [["control-center", "control-center"], ["notifications", "notification-center"]]) {
            const owner = target === "notifications" ? "center" : "controls"
            ipc(target, "open")
            tryVerify(() => host(name).visible, 1000)
            verify(host(name).slide.still && host(name).slide.position === 1, name)
            ipc(target, "close")
            verify(!host(name).visible, name)
            rest()
            shell.request(owner, true)
            tryVerify(() => host(name).visible, 1000)
            verify(!host(name).slide.still, name)
            rest()
            shell.request(owner, false)
            verify(host(name).visible, name)
            rest()
        }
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
        shell.request("controls", false)
        for (let i = 0; i < 40 && panel().slideY > -5; i++) wait(2)
        shell.request("controls", true)
        verify(panel().slideY < -4 && panel().slide.usable, "on its way: " + panel().slideY)
        tap(1000, bottom + panel().slideY + 8)
        verify(!shell.controlCenterOpen, "below them as they are now")
        rest()
        // with a card: what its catcher uncovers as it rides up.
        open("controls")
        panel().openDetail("wifi")
        rest()
        shell.request("controls", false)
        for (let i = 0; i < 40 && panel().slideY > -5; i++) wait(2)
        shell.request("controls", true)
        verify(panel().slideY < -4 && panel().slide.usable, "on its way: " + panel().slideY)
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
        tryVerify(() => panel().topView === "wifi", 1000)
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
        shell.request("controls", false)
        wait(60)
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

    // ── S14: what is drawn on top is what a tap gets.
    function prompt() {
        registry.displaysPrompt = { output: "eDP-1", label: "scale" }
        wait(30)
        const p = host("overlay-host"), card = p.mask.item
        verify(p.visible && card.width > 300)
        return { x: (1280 - p.width) / 2 + card.x, y: card.y, width: card.width, height: card.height }
    }
    function above(name) {
        const p = windows.find(e => e.name === "overlay-host")
        return windows.filter(e => e.name === name && e.w.visible && e.order > p.order).length > 0
    }
    function test_nothing_maps_over_the_prompt_data() {
        return [{ tag: "controls" }, { tag: "center" }, { tag: "launcher" }]
    }
    function test_nothing_maps_over_the_prompt(d) {
        const name = { controls: "control-center", center: "notification-center", launcher: "launcher" }[d.tag]
        prompt()
        ipc("bar", "show")
        send()
        open(d.tag)
        wait(400)
        for (const n of ["bar", "notifications", name]) verify(!host(n).visible, n + " waits")
        compare(at(640, 60), "overlay-host")
        registry.displaysPrompt = null
        tryVerify(() => host("bar").visible && host(name).visible, 1000, "then they come")
        if (d.tag === "controls") tryVerify(() => host("notifications").visible, 1000)
        rest()
        // asked for and taken back meanwhile: nothing comes.
        shell.request(d.tag, false)
        ipc("bar", "hide")
        rest()
        prompt()
        open(d.tag)
        ipc("bar", "show")
        shell.request(d.tag, false)
        ipc("bar", "hide")
        registry.displaysPrompt = null
        wait(300)
        verify(!host("bar").visible && !host(name).visible)
    }
    function test_what_is_open_stays_under_the_prompt() {
        ipc("bar", "show")
        send()
        open("controls")
        wait(300)
        prompt()
        for (const n of ["bar", "control-center"]) verify(host(n).visible && !above(n), n)
        verify(!host("notifications").visible, "the notices step aside")
        // on its way out it turns around, under it still.
        shell.request("controls", false)
        wait(60)
        ipc("control-center", "open")
        rest()
        verify(panel().visible && !above("control-center"))
        // gone for good, it waits; the notice can't take its other place yet.
        ipc("control-center", "close")
        rest()
        ipc("control-center", "open")
        rest()
        verify(!panel().visible && !host("notifications").visible)
        registry.displaysPrompt = null
        tryVerify(() => panel().visible && host("notifications").visible, 1000)
    }
    // ── S24: the last notice goes, the next comes right after.
    function test_a_later_notice_waits_for_the_prompt() {
        const n = send()
        wait(400)
        verify(host("notifications").visible)
        prompt()
        n.closed(2)
        for (let i = 0; i < 12; i++) {
            if (i === 4) send()
            verify(!above("notifications"), "at " + i * 40)
            wait(40)
        }
        registry.displaysPrompt = null
        tryVerify(() => host("notifications").visible, 1000, "then it comes")
    }
    // ── S25: its time doesn't run while nobody can read it.
    function test_a_notice_does_not_expire_behind_the_prompt() {
        send()
        wait(400)
        prompt()
        const n = noticeType.createObject(shell, { id: ++ids, summary: "short", expireTimeout: 300 })
        shell.data.find(d => "trackedNotifications" in d).notification(n)
        wait(900)
        compare(n.closes, 0, "still waiting")
        registry.displaysPrompt = null
        tryVerify(() => host("notifications").visible, 1000)
        tryVerify(() => host("notifications").notifications.every(w => w.notification !== n), 2000, "then it runs out")
    }
    // ── S15
    function test_a_notice_leaves_the_prompt_its_taps() {
        send()
        wait(400)
        const n = host("notifications"), o = place(n), r = n.hitRects[0]
        const x = o.x + r.x + r.width / 2, y = o.y + r.y + r.height / 2
        compare(at(x, y), "notifications")
        // as on an output too narrow for both.
        n.holes = [{ x: x - 20, y: y - 10, width: 40, height: 20 }]
        for (const [dx, dy, on] of [[0, 0, false], [-19, -9, false], [19, 9, false], [-22, 0, true], [22, 0, true], [0, -12, true], [0, 12, true]])
            compare(at(x + dx, y + dy) === "notifications", on, dx + "," + dy)
    }
    // ── S17
    function test_the_leaving_bar_lets_go() {
        ipc("bar", "show")
        rest()
        const f = finger(0, 1100, 10)
        compare(f.on, "bar")
        ipc("bar", "hide")
        f.to(1100, 200)
        compare(shell.surfaces.wanted, "none", "a drag")
        f.up()
        ipc("edge", "fallback", "topRight")
        compare(shell.surfaces.wanted, "none", "nor lisgd's report of it")
        rest()
        ipc("bar", "show")
        rest()
        const g = finger(1, 1100, 10).to(1100, 200)
        verify(shell.controlCenterOpen)
        ipc("bar", "hide")
        compare(shell.surfaces.wanted, "none", "a pull")
        g.to(1100, 300).up()
        compare(shell.surfaces.wanted, "none")
        rest()
        ipc("bar", "show")
        rest()
        const h = finger(2, 640, 10)
        ipc("bar", "hide")
        ipc("launcher", "open")
        h.up()
        compare(shell.surfaces.wanted, "launcher", "a tap")
        ipc("launcher", "close")
        rest()
        ipc("bar", "show")
        rest()
        const c = finger(3, 1200, 16)
        ipc("bar", "hide")
        c.up()
        compare(shell.surfaces.wanted, "none", "the clock")
    }
    // ── S18
    function test_the_closing_center_lets_go() {
        const n = send()
        wait(50)
        open("center")
        const c = host("notification-center")
        const all = find(c.contentItem, i => typeof i.clicked === "function" && i.implicitWidth === 24 && i.visible)
        const p = all.mapToItem(null, 12, 12)
        const f = finger(0, p.x, p.y)
        compare(f.on, "notification-center")
        ipc("notifications", "close")
        f.up()
        wait(30)
        compare(n.closes, 0)
        rest()
        open("center")
        tap(p.x, p.y)
        compare(n.closes, 1, "and works again")
    }
    // ── S19
    function test_every_window_is_on_its_own_output() {
        for (const e of windows) if (e.name !== "outside") compare(e.w.output, e.w.modelData, e.name)
    }
    function test_the_prompt_has_the_keyboard() {
        for (const [owner, name] of [["launcher", "launcher"], ["center", "notification-center"], ["controls", "control-center"]]) {
            open(owner)
            compare(host(name).wlr_keyboardFocus, WlrKeyboardFocus.Exclusive, owner)
            prompt()
            compare(host(name).wlr_keyboardFocus, WlrKeyboardFocus.OnDemand, owner)
            compare(host("overlay-host").wlr_keyboardFocus, WlrKeyboardFocus.Exclusive)
            registry.displaysPrompt = null
            compare(host(name).wlr_keyboardFocus, WlrKeyboardFocus.Exclusive, owner)
            shell.request(owner, false)
            rest()
        }
    }
    // ── S21
    function test_corners_mapped_late_take_nothing() {
        const c = windows.find(e => e.name === "corners")
        c.order = ++serial
        for (const [x, y] of [[1277, 4], [3, 4], [1277, 796], [3, 796]]) verify(at(x, y) !== "corners", x + "," + y)
        finger(0, 1277, 4).to(1277, 300).up()
        verify(shell.controlCenterOpen)
    }
    // ── S22
    function test_an_arriving_card_claims_where_it_is() {
        // the very first one just appears.
        send()
        wait(500)
        const n = host("notifications")
        const far = () => Math.max(...n.hitRects.map(r => r.x))
        const rest = far()
        send()
        let x = 0
        for (let i = 0; i < 10; i++) { wait(8); x = Math.max(x, far()) }
        verify(x > rest + 100, x + ", at rest " + rest)
        wait(400)
        compare(far(), rest)
    }
    // ── S23
    function test_a_press_from_before_is_no_tap_outside() {
        for (const [x, y, bar] of [[100, 4, false], [1100, 4, false], [1277, 400, false], [640, 10, true]]) {
            if (bar) ipc("bar", "show")
            rest()
            const f = finger(0, x, y)
            ipc("launcher", "open")
            f.up()
            compare(shell.surfaces.wanted, "launcher", f.on)
            rest()
            tap(x, y)
            compare(shell.surfaces.wanted, "none", f.on + ", one of its own")
            rest()
        }
    }
    // ── V1: a finger can land the moment the bar has gone.
    function test_the_top_strips_stay_mapped_under_the_bar() {
        ipc("bar", "show")
        rest()
        for (const n of ["edge:topLeft", "edge:topRight"]) {
            verify(host(n).visible, n)
            compare(host(n).claims.length, 0)
        }
        const order = serial
        ipc("bar", "hide")
        compare(at(100, 4), "edge:topLeft")
        compare(at(1100, 4), "edge:topRight")
        compare(serial, order, "no window had to map for it")
        rest()
        _niri().fullscreen = true
        verify(!host("edge:topLeft").visible, "a game keeps its edge")
    }

    // ── who takes what. `want` is written from the rules, not from the masks.
    function want(x, y, s) {
        const inside = (r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height
        if (s.prompt && inside(s.prompt)) return "overlay-host"
        if (s.notices.some(inside)) return "notifications"
        // as far down as it is drawn: all 32px at rest.
        if (s.bar && y < (s.shown ?? 32)) return "bar"
        if (!s.bar && !s.full && y < 8 && x < 320) return "edge:topLeft"
        if (!s.bar && !s.full && y < 8 && x >= 960) return "edge:topRight"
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
            const shown = d.notice && prompt === null && (d.owner === "none" || d.owner === "controls")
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
        if (d.notice && (d.owner === "none" || d.owner === "controls")) tryVerify(() => host("notifications").visible, 1000, "back after it")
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
    // while they move, and the prompt mapped before or after them.
    function test_sweep_moving_data() {
        const out = []
        for (const full of [false, true]) for (const owner of ["none", "controls", "center", "launcher"])
            for (const when of ["never", "first", "last"]) out.push({ tag: owner + (full ? " fullscreen" : "") + ", prompt " + when, full: full, owner: owner, when: when })
        return out
    }
    function test_sweep_moving(d) {
        _niri().fullscreen = d.full
        const bar = host("bar")
        let card = d.when === "first" ? prompt() : null
        // the panel and the center from their first frame on.
        const there = () => d.owner === "controls" ? panel().slide.usable : d.owner !== "center" || host("notification-center").usable
        const now = () => ({ bar: bar.usable, shown: bar.usable ? 32 + bar.claims[0].y : 0, full: d.full, owner: there() ? d.owner : "none", prompt: card, notices: [] })
        const owned = d.owner
        if (owned !== "none") shell.request(owned, true)
        tryVerify(() => !shell.surfaces.settling, 1000)
        if (d.when === "first") {
            d.owner = "none"
            ipc("bar", "show")
            for (let i = 0; i < 3; i++) { sweep(now(), "waiting", true); wait(40) }
            registry.displaysPrompt = null
            card = null
            d.owner = owned
        }
        else {
            rest()
            ipc("bar", "show")
        }
        // the windows take their new size in an event of their own.
        wait(16)
        let moving = 0
        for (let i = 0; i < 40 && bar.slide.active; i++) {
            const s = now()
            if (s.shown > 1 && s.shown < 31) moving++
            sweep(s, "the bar at " + s.shown, true)
            wait(8)
            if (i === 2 && d.when === "last") card = prompt()
        }
        verify(moving > 0, "seen on its way")
        rest()
        verify(there())
        sweep(now(), "at rest", true)
        ipc("bar", "hide")
        for (let i = 0; i < 40 && bar.slide.active; i++) { sweep(now(), "the bar leaving", true); wait(8) }
        rest()
        if (owned !== "controls") return
        // the panel turning around: its window takes the same all along.
        shell.request("controls", false)
        d.owner = "none"
        wait(40)
        sweep(now(), "the panel leaving", true)
        ipc("control-center", "open")
        d.owner = "controls"
        for (let i = 0; i < 40 && !panel().slide.still; i++) { sweep(now(), "the panel at " + panel().slideY, true); wait(8) }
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
