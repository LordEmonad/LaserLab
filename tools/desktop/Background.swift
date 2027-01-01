import AppKit

// Use a light neutral background so Finder’s black custom-background labels stay legible.
let size = NSSize(width: 620, height: 444)
let canvas = NSImage(size: size)
canvas.lockFocus()
NSGradient(starting: NSColor(srgbRed: 0.88, green: 0.94, blue: 1, alpha: 1),
           ending: NSColor(srgbRed: 0.98, green: 0.99, blue: 1, alpha: 1))!
    .draw(in: NSRect(origin: .zero, size: size), angle: 90)
let ink = NSColor(srgbRed: 0.045, green: 0.105, blue: 0.21, alpha: 1)
let blue = NSColor(srgbRed: 0.06, green: 0.40, blue: 0.90, alpha: 1)
func center(_ copy: String, _ y: CGFloat, _ sz: CGFloat, _ weight: NSFont.Weight, _ color: NSColor) {
    let text = NSAttributedString(string: copy, attributes: [
        .font: NSFont.systemFont(ofSize: sz, weight: weight), .foregroundColor: color])
    text.draw(at: NSPoint(x: (size.width - text.size().width)/2, y: size.height - y - text.size().height/2))
}
center("Install LaserLab", 40, 26, .bold, ink)
center("Drag LaserLab to Applications, then open it there.", 74, 15, .medium, ink)
let arrow = NSBezierPath()
arrow.move(to: NSPoint(x: 264, y: 286))
arrow.line(to: NSPoint(x: 356, y: 286))
arrow.move(to: NSPoint(x: 340, y: 302))
arrow.line(to: NSPoint(x: 356, y: 286))
arrow.line(to: NSPoint(x: 340, y: 270))
arrow.lineCapStyle = .round
arrow.lineJoinStyle = .round
arrow.lineWidth = 4
blue.setStroke()
arrow.stroke()
center("Mac says “LaserLab” Not Opened?", 256, 16, .semibold, ink)
center("Click Done, then open Setup Help below.", 279, 14, .regular, ink)
canvas.unlockFocus()
let raw = NSBitmapImageRep(data: canvas.tiffRepresentation!)!
try raw.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
