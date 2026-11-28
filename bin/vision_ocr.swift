import Foundation
import Vision
import CoreImage
import ImageIO

func runOCR(imagePath: String) {
    let url = URL(fileURLWithPath: imagePath)
    guard FileManager.default.fileExists(atPath: imagePath) else {
        print("{\"error\": \"Image file not found\"}")
        exit(1)
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ja-JP"]

    // Prefer CGImageSource / CIImage / URL handler; URL handler automatically handles EXIF orientation from phone cameras
    var handler: VNImageRequestHandler? = nil
    if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
       let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) {
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let rawOrientation = props?[kCGImagePropertyOrientation] as? UInt32
        let orientation = rawOrientation.flatMap { CGImagePropertyOrientation(rawValue: $0) } ?? .up
        // Render into standard RGBA8 CGImage if needed to ensure Vision compatibility across PNG/HEIC/JPEG/WebP
        let width = cgImage.width
        let height = cgImage.height
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        if let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ), let normalized = { () -> CGImage? in
            ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
            return ctx.makeImage()
        }() {
            handler = VNImageRequestHandler(cgImage: normalized, orientation: orientation, options: [:])
        } else {
            handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
        }
    } else {
        handler = VNImageRequestHandler(url: url, options: [:])
    }

    guard let imageHandler = handler else {
        print("{\"error\": \"Failed to initialize image handler\"}")
        exit(1)
    }

    do {
        try imageHandler.perform([request])
        let observations = request.results ?? []
        var lines: [[String: Any]] = []
        var fullTexts: [String] = []

        // Sort top-to-bottom (Vision origin is bottom-left, so higher y is higher on image)
        let sorted = observations.sorted { a, b in
            let ay = a.boundingBox.origin.y
            let by = b.boundingBox.origin.y
            if abs(ay - by) > 0.015 {
                return ay > by
            }
            return a.boundingBox.origin.x < b.boundingBox.origin.x
        }

        for obs in sorted {
            guard let top = obs.topCandidates(1).first else { continue }
            let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty { continue }
            fullTexts.append(text)
            lines.append([
                "text": text,
                "confidence": top.confidence,
                "box": [
                    "x": obs.boundingBox.origin.x,
                    "y": 1.0 - obs.boundingBox.origin.y - obs.boundingBox.height,
                    "w": obs.boundingBox.width,
                    "h": obs.boundingBox.height
                ]
            ])
        }

        let result: [String: Any] = [
            "text": fullTexts.joined(separator: "\n"),
            "lines": lines
        ]
        if let data = try? JSONSerialization.data(withJSONObject: result, options: []),
           let str = String(data: data, encoding: .utf8) {
            print(str)
        }
    } catch {
        let err = ["error": error.localizedDescription]
        if let data = try? JSONSerialization.data(withJSONObject: err),
           let str = String(data: data, encoding: .utf8) {
            print(str)
        }
        exit(1)
    }
}

if CommandLine.arguments.count < 2 {
    print("{\"error\": \"Usage: vision_ocr <image_path>\"}")
    exit(1)
}

runOCR(imagePath: CommandLine.arguments[1])
