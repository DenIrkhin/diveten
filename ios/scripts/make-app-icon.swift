// Draws DiveTen's app icon: the web's mark (web/public/favicon.svg), a white "10" on pool blue,
// as a 1024 × 1024 sRGB PNG with no alpha channel (App Store Connect rejects transparency) and square
// corners (iOS rounds them). The digits are plain paths, so no font is involved.
// Usage: swift ios/scripts/make-app-icon.swift <out.png>
import CoreGraphics
import Foundation
import ImageIO

let arguments = CommandLine.arguments
guard arguments.count == 2 else {
    FileHandle.standardError.write(Data("usage: swift ios/scripts/make-app-icon.swift <out.png>\n".utf8))
    exit(2)
}

let size = 1024
guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
    let context = CGContext(
        data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
else { fatalError("cannot make a 1024 × 1024 sRGB bitmap") }

// Top-left origin, as in the SVG.
context.translateBy(x: 0, y: CGFloat(size))
context.scaleBy(x: 1, y: -1)

// Pool blue #0c4a6e, the web's colour.
context.setFillColor(CGColor(srgbRed: 12 / 255, green: 74 / 255, blue: 110 / 255, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: size, height: size))

context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))

// The "1": a stem with a flag at its top left.
let one = CGMutablePath()
one.addLines(between: [
    CGPoint(x: 306, y: 252), CGPoint(x: 410, y: 252), CGPoint(x: 410, y: 772), CGPoint(x: 306, y: 772),
    CGPoint(x: 306, y: 376), CGPoint(x: 200, y: 446), CGPoint(x: 200, y: 326),
])
one.closeSubpath()
context.addPath(one)
context.fillPath()

// The "0": an elliptical ring, filled even-odd so its middle stays blue.
let zero = CGMutablePath()
zero.addEllipse(in: CGRect(x: 504, y: 252, width: 320, height: 520))
zero.addEllipse(in: CGRect(x: 604, y: 342, width: 120, height: 340))
context.addPath(zero)
context.fillPath(using: .evenOdd)

guard let image = context.makeImage(),
    let destination = CGImageDestinationCreateWithURL(
        URL(filePath: arguments[1]) as CFURL, "public.png" as CFString, 1, nil)
else { fatalError("cannot write \(arguments[1])") }
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else { fatalError("cannot write \(arguments[1])") }
