/**
 * every SF Symbol the shell draws. update.ts extracts exactly these into the
 * private private-assets repo; Symbol.qml loads them from there at runtime.
 *
 * current names only: Apple renamed some symbols (airplayaudio is now
 * airplay.audio) and the extractor doesn't follow the old names.
 */
export const symbolNames = [
  "airplay.audio",
  "arrow.trianglehead.2.clockwise.rotate.90.circle.fill",
  "battery.100percent",
  "bluetooth",
  "bluetooth.slash",
  "bolt.fill",
  "gauge.with.dots.needle.50percent",
  "gearshape.fill",
  "globe.americas.fill",
  "inset.filled.topthird.rectangle",
  "leaf.fill",
  "moon.fill",
  "paintpalette.fill",
  "power.circle.fill",
  "speaker.slash.fill",
  "speaker.wave.3.fill",
  "sun.max.fill",
  "wifi",
  "wifi.slash",
] as const;

export type SymbolName = (typeof symbolNames)[number];
