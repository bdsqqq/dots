// the real sound vertical on the real SoundProvider.qml, run as Registry.qml
// runs it; what wpctl and pipewire do is the test's (Quickshell.run).
import QtQml
import "Logic.js" as Logic
QtObject {
    id: sound
    property var book: Logic.emptyBook
    property var avail: ({ status: "loading" })
    property int generation: 0
    readonly property var state: avail.status === "ready" ? avail.state : null
    readonly property var pending: Logic.pendingOf(book, "sound") ?? null
    function commit(next: var): void {
        const done = Logic.settledBetween(book, next)
        book = next
        for (const request of done) provider.settled(request)
        const waited = done.length > 0 ? Logic.resumeIn(book, "sound", avail, Date.now()) : null
        if (!waited) return
        commit(waited.book)
        if (waited.dispatch) provider.dispatch(waited.dispatch.request, waited.dispatch.op, waited.dispatch.target)
    }
    function adopt(): void {
        avail = Logic.adoptIn("sound", provider.readback, ++generation)
        commit(Logic.observeIn(book, "sound", avail))
    }
    function invoke(op: string, input: var): var {
        const begun = Logic.invokeIn(book, "sound", op, input, avail, Date.now())
        commit(begun.book)
        if (begun.dispatch) provider.dispatch(begun.dispatch.request, op, begun.dispatch.target)
        return begun.start
    }
    property SoundProvider provider: SoundProvider {
        onReadbackChanged: sound.adopt()
        onFailed: (request, reason) => sound.commit(Logic.failRequest(sound.book, request, reason))
    }
    Component.onCompleted: adopt()
}
