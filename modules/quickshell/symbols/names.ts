/**
 * every SF Symbol the shell draws. update.ts extracts exactly these into the
 * private private-assets repo; Symbol.qml loads them from there at runtime.
 *
 * current names only: Apple renamed some symbols (airplayaudio is now
 * airplay.audio) and the extractor doesn't follow the old names.
 */
export const symbolNames = [
  "airplay.audio",
  "arrow.left.arrow.right",
  "arrow.trianglehead.2.clockwise.rotate.90.circle.fill",
  "asterisk",
  "battery.0percent",
  "battery.100percent",
  "battery.100percent.bolt",
  "battery.25percent",
  "battery.50percent",
  "battery.75percent",
  "bluetooth",
  "bluetooth.slash",
  "bolt.fill",
  "chevron.left",
  "chevron.right",
  "display",
  "display.2",
  "gamecontroller.fill",
  "gauge.with.dots.needle.50percent",
  "gearshape.fill",
  "globe.americas.fill",
  "inset.filled.topthird.rectangle",
  "leaf.fill",
  "moon.fill",
  "paintpalette.fill",
  "power.circle.fill",
  "rotate.right.fill",
  "speaker.slash.fill",
  "speaker.wave.3.fill",
  "sun.max.fill",
  "sun.min.fill",
  "wifi",
  "wifi.slash",
  "xmark",
] as const;

export type SymbolName = (typeof symbolNames)[number];
