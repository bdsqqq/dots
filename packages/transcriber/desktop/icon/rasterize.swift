// usage: rasterize <size> <in.svg> <out.png> [<size> <in.svg> <out.png> ...]
// Uses AppKit's own SVG support, so the icon matches what macOS draws.
import AppKit

var args = Array(CommandLine.arguments.dropFirst())
guard args.count % 3 == 0, !args.isEmpty else { FileHandle.standardError.write("usage: rasterize <size> <in.svg> <out.png> ...\n".data(using: .utf8)!); exit(2) }
while !args.isEmpty {
  let size = Int(args.removeFirst())!, input = args.removeFirst(), output = args.removeFirst()
  guard let image = NSImage(contentsOf: URL(fileURLWithPath: input)) else { FileHandle.standardError.write("cannot read \(input)\n".data(using: .utf8)!); exit(1) }
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  rep.size = NSSize(width: size, height: size)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSGraphicsContext.current!.imageInterpolation = .high
  image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
  NSGraphicsContext.restoreGraphicsState()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output))
}
