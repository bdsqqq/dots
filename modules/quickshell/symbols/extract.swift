// extract.swift
// dumps SF Symbols as Apple stores them: annotated SVG with every layer's
// hierarchy level, variable-value threshold, knockout and motion data.
//
// the system catalogs (CoreGlyphs and the private CoreGlyphsPrivate, which
// holds bluetooth) keep each symbol as a compact binary SVG. CoreUI's
// CUICatalog cuts a one-symbol catalog out of them, and CoreSVG writes that
// rendition back out as plain SVG. none of it is public API; the approach
// follows https://gist.github.com/adamselby/79e54012c9616bf6e7b26930ae79bc65.
//
// only the regular weight is written: the shell draws one weight.
// macOS only. the output goes to the private private-assets repo, never here.
//
//   swift extract.swift <outdir> name [name...]

import Foundation
import ObjectiveC

typealias InitURL = @convention(c) (AnyObject, Selector, NSURL, UnsafeMutablePointer<NSError?>?) -> AnyObject?
typealias InitBytes = @convention(c) (AnyObject, Selector, UnsafeRawPointer, Int, UnsafeMutablePointer<NSError?>?) -> AnyObject?
typealias Getter = @convention(c) (AnyObject, Selector) -> AnyObject?
typealias GetterWithArg = @convention(c) (AnyObject, Selector, AnyObject) -> AnyObject?
typealias IntGetter = @convention(c) (AnyObject, Selector) -> Int
typealias Enumerate = @convention(c) (AnyObject, Selector, @convention(block) (AnyObject) -> Void) -> Void
typealias WriteSVG = @convention(c) (UnsafeRawPointer, CFMutableData, CFDictionary?) -> Void

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("extract.swift: \(message)\n".utf8))
    exit(1)
}

/// a typed IMP for a private selector; these classes aren't in any header.
func method<T>(_ target: AnyObject, _ name: String, as _: T.Type) -> T? {
    let selector = NSSelectorFromString(name)
    guard let cls = object_getClass(target), class_respondsToSelector(cls, selector) else { return nil }
    return unsafeBitCast(class_getMethodImplementation(cls, selector), to: T.self)
}

func call(_ target: AnyObject, _ name: String) -> AnyObject? {
    method(target, name, as: Getter.self)?(target, NSSelectorFromString(name))
}

func callInt(_ target: AnyObject, _ name: String) -> Int {
    // the getters return small integers; only the low bits are defined.
    (method(target, name, as: IntGetter.self)?(target, NSSelectorFromString(name)) ?? -1) & 0xFFFF
}

guard CommandLine.arguments.count >= 3 else { fail("usage: swift extract.swift <outdir> name [name...]") }
let outDir = URL(fileURLWithPath: CommandLine.arguments[1])
let names = CommandLine.arguments.dropFirst(2)

guard Bundle(path: "/System/Library/PrivateFrameworks/CoreUI.framework")?.load() == true,
      let catalogClass = NSClassFromString("CUICatalog") as? NSObject.Type else { fail("CoreUI unavailable") }
guard let coreSVG = dlopen("/System/Library/PrivateFrameworks/CoreSVG.framework/CoreSVG", RTLD_NOW),
      let writeSymbol = dlsym(coreSVG, "CGSVGDocumentWriteToData") else { fail("CoreSVG unavailable") }
let writeSVG = unsafeBitCast(writeSymbol, to: WriteSVG.self)

func newCatalog() -> AnyObject {
    catalogClass.perform(NSSelectorFromString("alloc"))!.takeUnretainedValue()
}

let catalogs: [AnyObject] = [
    "/System/Library/CoreServices/CoreGlyphs.bundle/Contents/Resources/Assets.car",
    "/System/Library/PrivateFrameworks/SFSymbols.framework/Versions/A/Resources/CoreGlyphsPrivate.bundle/Contents/Resources/Assets.car",
].compactMap { path in
    let catalog = newCatalog()
    return method(catalog, "initWithURL:error:", as: InitURL.self)?(
        catalog, NSSelectorFromString("initWithURL:error:"), NSURL(fileURLWithPath: path), nil)
}
if catalogs.isEmpty { fail("no symbol catalogs found") }

let regularWeight = 4
/// CoreUI's right-to-left direction. symbols that face a way (speaker.slash.fill)
/// also ship a mirrored copy for RTL languages; only 5 (LTR) or 0 (any) are wanted.
let rightToLeft = 4

/// the regular-weight rendition of `name` as SVG text, from the first catalog that has it.
func regularSVG(_ name: String) -> Data? {
    for catalog in catalogs {
        let selector = NSSelectorFromString("dataForVectorGlyphsWithNames:")
        guard let slice = method(catalog, "dataForVectorGlyphsWithNames:", as: GetterWithArg.self)?(
                catalog, selector, [name] as NSArray) as? Data, !slice.isEmpty else { continue }
        let mini = newCatalog()
        let made = slice.withUnsafeBytes { bytes in
            method(mini, "initWithBytes:length:error:", as: InitBytes.self)?(
                mini, NSSelectorFromString("initWithBytes:length:error:"), bytes.baseAddress!, bytes.count, nil)
        }
        guard let made else { continue }

        var found: Data?
        let visit: @convention(block) (AnyObject) -> Void = { lookup in
            guard found == nil, let key = call(lookup, "renditionKey"),
                  callInt(key, "themeGlyphWeight") == regularWeight,
                  callInt(key, "themeDirection") != rightToLeft,
                  let rendition = call(lookup, "_rendition"),
                  let document = call(rendition, "svgDocument") else { return }
            let xml = NSMutableData()
            writeSVG(Unmanaged.passUnretained(document).toOpaque(), xml as CFMutableData, nil)
            if xml.length > 0 { found = xml as Data }
        }
        method(made, "enumerateNamedLookupsUsingBlock:", as: Enumerate.self)?(
            made, NSSelectorFromString("enumerateNamedLookupsUsingBlock:"), visit)
        if let found { return found }
    }
    return nil
}

try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
for name in names {
    guard let svg = regularSVG(name) else { fail("\(name): not in the system symbol catalogs (aliases don't resolve; use the current name)") }
    try svg.write(to: outDir.appendingPathComponent("\(name).svg"))
    print(name)
}
