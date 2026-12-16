// resolve.swift
// maps SF Symbol names to the SF Pro character that draws them.
//
// SF Pro carries the symbols as glyphs in the U+100000 plane, but nothing in
// the font or in Apple's metadata maps a name like "speaker.wave.3" to its
// character. so this renders every SF Pro symbol glyph and every requested
// symbol (via AppKit) into the same normalized bitmap and picks the closest
// glyph. the winner must beat the runner-up by `minMargin`, or the name fails:
// a near tie means the match can't be trusted.
//
// macOS only (AppKit + the installed SF Pro). the output is committed so linux
// hosts never run this.
//
//   swift resolve.swift <SF-Pro.ttf> name [name...] > glyphs.json

import AppKit
import CoreText

let side = 48
let minMargin = 2.0

func normalized(_ draw: (CGContext) -> CGRect?) -> [UInt8]? {
    let big = 256
    let gray = CGColorSpaceCreateDeviceGray()
    guard let ctx = CGContext(data: nil, width: big, height: big, bitsPerComponent: 8, bytesPerRow: big,
                              space: gray, bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
    ctx.setFillColor(gray: 0, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: big, height: big))
    ctx.setFillColor(gray: 1, alpha: 1)
    guard let ink = draw(ctx), ink.width > 0, ink.height > 0, let image = ctx.makeImage() else { return nil }
    guard let out = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side,
                              space: gray, bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
    out.setFillColor(gray: 0, alpha: 1)
    out.fill(CGRect(x: 0, y: 0, width: side, height: side))
    out.interpolationQuality = .high
    let scale = CGFloat(side - 4) / max(ink.width, ink.height)
    let w = ink.width * scale, h = ink.height * scale
    let dst = CGRect(x: (CGFloat(side) - w) / 2, y: (CGFloat(side) - h) / 2, width: w, height: h)
    guard let crop = image.cropping(to: CGRect(x: ink.minX, y: CGFloat(big) - ink.maxY, width: ink.width, height: ink.height)) else { return nil }
    out.draw(crop, in: dst)
    guard let data = out.data else { return nil }
    let pixels = data.bindMemory(to: UInt8.self, capacity: side * side)
    return Array(UnsafeBufferPointer(start: pixels, count: side * side))
}

func glyphBitmap(_ font: CTFont, _ glyph: CGGlyph) -> [UInt8]? {
    guard let path = CTFontCreatePathForGlyph(font, glyph, nil) else { return nil }
    let box = path.boundingBoxOfPath
    return normalized { ctx in
        let scale = 220 / max(box.width, box.height)
        ctx.translateBy(x: 18 - box.minX * scale, y: 18 - box.minY * scale)
        ctx.scaleBy(x: scale, y: scale)
        ctx.addPath(path)
        ctx.fillPath()
        return CGRect(x: 18, y: 18, width: box.width * scale, height: box.height * scale).insetBy(dx: -1, dy: -1)
    }
}

func symbolBitmap(_ name: String) -> [UInt8]? {
    let config = NSImage.SymbolConfiguration(pointSize: 200, weight: .regular)
    guard let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(config) else { return nil }
    var rect = CGRect(origin: .zero, size: image.size)
    guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { return nil }
    let w = cg.width, h = cg.height
    guard let alpha = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue),
          let alphaData = alpha.data else { return nil }
    alpha.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    let a = alphaData.bindMemory(to: UInt8.self, capacity: w * h)
    var minX = w, minY = h, maxX = -1, maxY = -1
    for y in 0..<h {
        for x in 0..<w where a[y * w + x] > 40 {
            minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
        }
    }
    guard maxX >= minX else { return nil }
    let ink = CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
    return normalized { ctx in
        let scale = 220 / max(ink.width, ink.height)
        guard let mask = cg.cropping(to: CGRect(x: ink.minX, y: CGFloat(h) - ink.maxY, width: ink.width, height: ink.height)) else { return nil }
        let dst = CGRect(x: 18, y: 18, width: ink.width * scale, height: ink.height * scale)
        ctx.clip(to: dst, mask: mask)
        ctx.fill(dst)
        return dst
    }
}

func distance(_ a: [UInt8], _ b: [UInt8]) -> Int {
    var total = 0
    for i in 0..<a.count { total += abs(Int(a[i]) - Int(b[i])) }
    return total
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments.dropFirst()
guard let fontPath = args.first, args.count > 1 else { fail("usage: resolve.swift <SF-Pro.ttf> name [name...]") }
guard let descriptors = CTFontManagerCreateFontDescriptorsFromURL(URL(fileURLWithPath: fontPath) as CFURL) as? [CTFontDescriptor],
      let descriptor = descriptors.first else { fail("can't read font: \(fontPath)") }
// loading SF-Pro.ttf by url picks its first named instance, Compressed
// Ultralight, whose symbols are too thin to match AppKit's. pin the variation
// axes to regular weight (wght 400) and normal width (wdth 100) instead;
// traits don't move a variable font's axes.
func tag(_ s: String) -> Int { s.unicodeScalars.reduce(0) { ($0 << 8) | Int($1.value) } }
let regular = CTFontDescriptorCreateCopyWithAttributes(descriptor, [
    kCTFontVariationAttribute: [tag("wght"): 400, tag("wdth"): 100],
] as CFDictionary)
let font = CTFontCreateWithFontDescriptor(regular, 100, nil)

let charset = CTFontCopyCharacterSet(font) as CharacterSet
var glyphs: [(codepoint: UInt32, bitmap: [UInt8])] = []
for cp in UInt32(0x100000)...UInt32(0x10FFFD) {
    guard let scalar = Unicode.Scalar(cp), charset.contains(scalar) else { continue }
    var utf16 = Array(String(Character(scalar)).utf16)
    var glyph = [CGGlyph](repeating: 0, count: utf16.count)
    guard CTFontGetGlyphsForCharacters(font, &utf16, &glyph, utf16.count), glyph[0] != 0,
          let bitmap = glyphBitmap(font, glyph[0]) else { continue }
    glyphs.append((cp, bitmap))
}
if glyphs.isEmpty { fail("no SF Symbols glyphs in \(fontPath)") }

var resolved: [String: String] = [:]
var failures: [String] = []
for name in args.dropFirst() {
    guard let target = symbolBitmap(name) else { failures.append("\(name): not an SF Symbol on this mac"); continue }
    var ranked = glyphs.map { (codepoint: $0.codepoint, d: distance(target, $0.bitmap)) }
    ranked.sort { $0.d < $1.d }
    let margin = Double(ranked[1].d) / Double(max(1, ranked[0].d))
    if margin < minMargin {
        failures.append("\(name): ambiguous (runner-up only \(String(format: "%.1f", margin))x worse)")
        continue
    }
    resolved[name] = String(format: "%X", ranked[0].codepoint)
}
if !failures.isEmpty { fail(failures.joined(separator: "\n")) }

let json = try JSONSerialization.data(withJSONObject: resolved, options: [.prettyPrinted, .sortedKeys])
print(String(data: json, encoding: .utf8)!)
