// Symbol.qml
// an SF Symbol drawn from Apple's own vector layers: hierarchical opacity,
// variable value (volume bars), slash cutouts, and SF Symbols-style replace
// when `name` changes (shared shapes slide, the rest shrink and fade, slashes
// draw on), but only one already on screen: a symbol that appears, or whose
// first real name comes in, is just there. see SymbolLogic.js (parse.ts) for the data and timing.
//
// the SVGs come from the private private-assets repo (extract.swift, nix
// links them to $XDG_DATA_HOME/sf-symbols). a missing one draws nothing and
// warns once.
//
// @prop name - SF Symbol name, one of names.ts
// @prop pointSize - like a font's: 13 draws the template's own size
// @prop symbolScale - "small" | "medium" | "large", apple's optical scales
// @prop value - 0..1 lights variable layers up to it; -1 shows no value
// @prop known - `name` and `value` are read, not stand-ins (primitives/Settled.qml)
// where the host has a Settled, or nothing animates, use PlainSymbol.qml.

import QtQuick
import "../primitives" as Primitives

PlainSymbol {
    id: root

    property bool known: true

    // unused: a running shell can't reload to an older Symbol.qml, which has
    // this, from one without ("Layer is not a type").
    component Layer: SymbolLayer {}

    settled: Primitives.Settled {
        item: root
        known: root.known
    }
}
