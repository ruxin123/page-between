import AppKit

let mobile = CommandLine.arguments.contains("--mobile")
let size = 1024
let bitmap = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: mobile ? 3 : 4,
  hasAlpha: !mobile, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: size * 4,
  bitsPerPixel: 32)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
let context = NSGraphicsContext.current!.cgContext
context.translateBy(x: 0, y: CGFloat(size))
context.scaleBy(x: CGFloat(size) / 40, y: -CGFloat(size) / 40)
let bounds = mobile ? NSRect(x: 0, y: 0, width: 40, height: 40)
                    : NSRect(x: 3, y: 3, width: 34, height: 34)
let radius: CGFloat = mobile ? 0 : 8
let tile = NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
func color(_ rgb: Int) -> NSColor {
  NSColor(srgbRed: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
          blue: CGFloat(rgb & 255) / 255, alpha: 1)
}
NSGradient(starting: color(0x4279CD), ending: color(0x163C86))!.draw(in: tile, angle: 73)
context.translateBy(x: bounds.minX, y: bounds.minY)
context.scaleBy(x: bounds.width / 40, y: bounds.height / 40)
func fold(_ rgb: Int, _ points: [(CGFloat, CGFloat)]) {
  let path = NSBezierPath()
  path.move(to: NSPoint(x: points[0].0, y: points[0].1))
  for (x, y) in points.dropFirst() { path.line(to: NSPoint(x: x, y: y)) }
  path.close()
  color(rgb).setFill()
  path.fill()
}
fold(0xB4D5FC, [(5,13), (20,20), (35,13), (29,27), (20,30), (11,27)])
fold(0xFFF9EC, [(20,20), (35,13), (29,27), (20,30)])
fold(0xFFF9EC, [(8,10), (14,11), (19,14), (19,18), (8,13)])
fold(0xFFF9EC, [(32,10), (26,11), (21,14), (21,18), (32,13)])
fold(0xFFFFFF, [(5,13), (20,20), (11,27)])
fold(0xFC6652, [(27,16.7), (27,31), (25,29), (23,32), (23,18.5)])
NSGraphicsContext.restoreGraphicsState()
try bitmap.representation(using: .png, properties: [:])!.write(
  to: URL(fileURLWithPath: CommandLine.arguments[1]))
