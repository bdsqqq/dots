// StillLayer.qml
// one layer of a Symbol at rest.
//
// @prop path - a layer of SymbolLogic's SymbolData, or null
// @prop cuts - it is a cutter: a mask, whole whatever its strength

import QtQuick
import QtQuick.Shapes
import "SymbolLogic.js" as Logic

Shape {
    id: root

    required property Item symbol
    property var path: null
    property bool cuts: false
    readonly property real strength: cuts || !path || !symbol ? 1 : Logic.layerOpacity(path, symbol.value) * path.opacity

    // `?.`: destroyed, it is blank to its own bindings before it is gone.
    x: symbol?.placed.x ?? 0
    y: symbol?.placed.y ?? 0
    visible: !!path
    // not in the colour's alpha: that is 16 bits, and half of white rounds the
    // other way.
    opacity: strength
    // the curve renderer antialiases in the shader: sharp at any size, no msaa.
    preferredRendererType: Shape.CurveRenderer

    ShapePath {
        fillColor: root.cuts ? "black" : root.symbol?.color ?? "black"
        strokeColor: "transparent"
        strokeWidth: 0
        fillRule: ShapePath.WindingFill
        readonly property real unit: root.symbol?.placed.pathScale ?? 1
        scale: Qt.size(unit, unit)
        pathElements: !root.path ? [] : [Glyphs.svg(root.path.d)]
    }
}
