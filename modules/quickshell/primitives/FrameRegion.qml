// FrameRegion.qml
// a window Region that follows a Frame's painted outline: its item and its
// four resolved radii, never role constants, so blur matches what's drawn.
// for a window's BackgroundEffect.blurRegion; the window decides when to
// set it (null when the frame is gone). keep input masks separate.
//
// @prop frame - the Frame to follow, or null

import Quickshell

Region {
    property Frame frame: null

    item: frame
    topLeftRadius: frame ? frame.metrics.topLeft : 0
    topRightRadius: frame ? frame.metrics.topRight : 0
    bottomRightRadius: frame ? frame.metrics.bottomRight : 0
    bottomLeftRadius: frame ? frame.metrics.bottomLeft : 0
}
