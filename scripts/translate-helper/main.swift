// Translates one text with the translation built into macOS 26 and later, offline.
// Input (stdin):   {"text": "...", "target": "en"}
// Output (stdout): {"text": "..."} or {"error": "not_installed" | "unsupported" | "failed" | "os_too_old" | "bad_request"}
import Foundation
import NaturalLanguage
import Translation

struct Request: Decodable {
    let text: String
    let target: String
}

func reply(_ value: [String: String]) -> Never {
    if let data = try? JSONEncoder().encode(value) { FileHandle.standardOutput.write(data) }
    exit(0)
}

guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile()) else {
    reply(["error": "bad_request"])
}
if #available(macOS 26.0, *) {
    guard let language = NLLanguageRecognizer.dominantLanguage(for: request.text) else { reply(["error": "unsupported"]) }
    let source = Locale.Language(identifier: language.rawValue)
    let target = Locale.Language(identifier: request.target)
    switch await LanguageAvailability().status(from: source, to: target) {
    case .installed: break
    case .supported: reply(["error": "not_installed"])
    default: reply(["error": "unsupported"])
    }
    do {
        let session = TranslationSession(installedSource: source, target: target)
        reply(["text": try await session.translate(request.text).targetText])
    } catch {
        reply(["error": "failed"])
    }
}
reply(["error": "os_too_old"])
