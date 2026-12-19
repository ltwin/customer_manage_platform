// Vite 在 macOS 上按需编译，只通过标准输入读取去掉 EXIF 的缩略图。
import Foundation
import Vision

struct Point: Encodable {
    let x, y: Double
    init(_ p: VNRecognizedPoint) {
        x = Double(p.location.x)
        y = 1 - Double(p.location.y)
    }
}
struct Person: Encodable {
    let nose: Point
    let ankles: [Point]
}
struct Signals: Encodable {
    var angle: Double?
    var people = [Person]()
}
let image = FileHandle.standardInput.readDataToEndOfFile()
let handler = VNImageRequestHandler(data: image)
let horizon = VNDetectHorizonRequest()
let pose = VNDetectHumanBodyPoseRequest()
var result = Signals()
if let _ = try? handler.perform([horizon]), let o = horizon.results?.first {
    result.angle = Double(o.angle) * 180 / .pi
}
if let _ = try? handler.perform([pose]) {
    for body in (pose.results ?? []).prefix(6) {
        guard let points = try? body.recognizedPoints(.all),
              let nose = points[.nose], nose.confidence > 0.45 else { continue }
        let feet = [points[.leftAnkle], points[.rightAnkle]].compactMap { p -> Point? in
            guard let p, p.confidence > 0.5 else { return nil }
            return Point(p)
        }
        if !feet.isEmpty { result.people.append(Person(nose: Point(nose), ankles: feet)) }
    }
}
FileHandle.standardOutput.write(try JSONEncoder().encode(result))
