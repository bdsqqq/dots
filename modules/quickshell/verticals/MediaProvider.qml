// MediaProvider.qml
// the media vertical's provider (media.ts), from Quickshell.Services.Mpris
// (names checked against 0.3.2, src/services/mpris/player.hpp).
//
// events only: players come and go in `Mpris.players`, the rest is their
// PropertiesChanged. `position` never enters the readback; it is read once
// when a skip is sent and again on its change signals until that skip
// settles, to tell a restarted track. `play()`, `pause()`, `next()` and
// `previous()` only send: every property here is what the player reported.
//
// a player that doesn't answer its first property read is never listed.
//
// `readback` is kept current only while a view holds it or a request waits,
// at most once a frame. otherwise only the recency clock and the hand pick
// follow the players, and whoever reads calls `refresh` first.
//
// provider contract (what Registry.qml uses; a stub implements the same):
//   readback: media.ts MediaReadback
//   dispatch(request, op, target)          target: { id, gen, playing?, … }, media.ts Sent
//   settled(request)                       that request no longer waits
//   hold(key, on)                          a view shows this
//   refresh()                              bring `readback` up to date now
//   failed(request, reason)                "disappeared"
//
// @prop registry - Registry.qml: other verticals' state and `invoke`

import QtQuick
import Quickshell
import Quickshell.Services.Mpris
import "Logic.js" as Logic

Scope {
    id: provider

    property var registry: null
    signal failed(string request, string reason)

    // one clock for "which came last" across players, and for `gen`. a plain
    // object: reading it in a binding waits on nothing.
    readonly property var clock: ({ now: 0 })
    function tick(): int { return ++clock.now }

    property var entries: []
    property var chosen: null // { gen, at }
    property var waits: ({}) // request id → gen; replaced, never changed in place
    property int asked: 0 // gen of the last request's player

    // after anything that can end a hand pick: a player starts, stops or quits.
    function reviewChoice(): void {
        if (chosen && !Logic.mediaKept(read().players, chosen)) chosen = null
    }

    function freeSeat(): int {
        let n = 1
        while (entries.some(e => e.seat === n)) n++
        return n
    }

    Instantiator {
        model: Mpris.players
        delegate: QtObject {
            id: entry
            required property var modelData
            property int gen: 0
            property int seat: 0
            property int started: 0
            property int changed: 0
            property int restarts: 0
            // where the track was when a skip was sent; -1: none waits.
            property real skippedAt: -1
            readonly property string mark: Logic.mediaMark({
                status: modelData.playbackState,
                track: modelData.uniqueId,
                identity: modelData.identity,
                title: modelData.trackTitle,
                artist: modelData.trackArtist
            })
            onMarkChanged: changed = provider.tick()
            Component.onCompleted: {
                seat = provider.freeSeat()
                // a bus name handed straight to another process keeps its gen: a press could
                // reach the new owner. accepted: quickshell sends by name, at worst it pauses the wrong player.
                gen = provider.tick()
                changed = gen
                if (modelData.isPlaying) started = gen
            }
            readonly property Connections heard: Connections {
                target: entry.modelData
                function onPlaybackStateChanged() {
                    if (entry.modelData.playbackState === MprisPlaybackState.Playing) entry.started = provider.tick()
                    provider.reviewChoice()
                }
            }
            readonly property Connections moved: Connections {
                target: entry.skippedAt >= 0 ? entry.modelData : null
                function onPositionChanged() {
                    const at = entry.modelData.position
                    if (at >= 2 || at > entry.skippedAt - 0.5) return
                    entry.skippedAt = -1
                    entry.restarts += 1
                }
            }
        }
        onObjectAdded: (index, object) => {
            provider.entries = provider.entries.concat([object])
            provider.reviewChoice()
        }
        onObjectRemoved: (index, object) => {
            const gen = object.gen
            // first: with no player left there is no state to settle against.
            for (const request of Object.keys(provider.waits))
                if (provider.waits[request] === gen) provider.failed(request, "disappeared")
            provider.entries = provider.entries.filter(e => e !== object)
            provider.reviewChoice()
        }
    }

    property var holds: ({})
    readonly property bool live: Object.keys(holds).length > 0 || Object.keys(waits).length > 0
    function hold(key: string, on: bool): void {
        if (!!holds[key] === on) return
        const next = Object.assign({}, holds)
        if (on) next[key] = true
        else delete next[key]
        holds = next
        // now, not next frame: the view opens on what is true.
        if (on) refresh()
    }

    property var readback: ({ players: [], chosen: null, asked: 0 })
    function refresh(): void {
        const next = read()
        if (JSON.stringify(next) !== JSON.stringify(readback)) readback = next
    }

    // waits on every player's properties, only while live.
    readonly property var latest: live ? read() : null
    onLatestChanged: if (latest) frame.start()
    Timer {
        id: frame
        interval: 16
        onTriggered: if (provider.live) provider.refresh()
    }

    function read(): var {
        const players = []
        for (const e of entries) {
            const p = e ? e.modelData : null
            if (!p) continue
            players.push({
                gen: e.gen,
                name: p.dbusName,
                // cut here too: a change past the cut is none.
                identity: Logic.mediaText(p.identity),
                title: Logic.mediaText(p.trackTitle),
                artist: Logic.mediaText(p.trackArtist),
                status: p.playbackState === MprisPlaybackState.Playing ? "playing" : p.playbackState === MprisPlaybackState.Paused ? "paused" : "stopped",
                canPlay: p.canPlay,
                canPause: p.canPause,
                canGoNext: p.canGoNext,
                canGoPrevious: p.canGoPrevious,
                track: p.uniqueId,
                restarts: e.restarts,
                seat: e.seat,
                started: e.started,
                changed: e.changed
            })
        }
        return { players: players, chosen: chosen, asked: asked }
    }

    function dispatch(request: string, op: string, target: var): void {
        const e = target ? entries.find(x => x.gen === target.gen) : undefined
        if (!e || !e.modelData) { failed(request, "disappeared"); return }
        asked = e.gen
        if (op === "selectPlayer") {
            chosen = { gen: e.gen, at: tick() }
            refresh()
            return
        }
        waits = Object.assign({}, waits, { [request]: e.gen })
        const p = e.modelData
        if (op === "setPlaying") {
            if (target.playing) p.play()
            else p.pause()
            return
        }
        e.skippedAt = p.position
        if (op === "next") p.next()
        else p.previous()
    }

    // writes are one at a time (vertical.ts begin): no other skip waits.
    function settled(request: string): void {
        const e = entries.find(x => x.gen === waits[request])
        if (e) e.skippedAt = -1
        const next = Object.assign({}, waits)
        delete next[request]
        waits = next
    }
}
