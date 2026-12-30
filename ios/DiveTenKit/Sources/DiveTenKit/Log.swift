import Foundation
import os

/// The app's and the widget's log: one subsystem, a category for each area. Entries stay in the
/// device's log; nothing sends them anywhere. Every string is logged as public, so an entry holds only
/// fixed words, the app's version, route templates, error kinds and codes, HTTP statuses and the
/// app's field names: never a value from a request, a reply, the device's lists or the account, and
/// never a URL or an error's own text, which can hold one.
public enum Log {
    private static let subsystem = "com.diveten"
    /// Requests that failed.
    public static let network = Logger(subsystem: subsystem, category: "network")
    /// Replies and saved data the app cannot read.
    public static let decoding = Logger(subsystem: subsystem, category: "decoding")
    /// Sign-ins that failed and sessions that ended.
    public static let signIn = Logger(subsystem: subsystem, category: "sign-in")
    /// The device's files and Keychain.
    public static let storage = Logger(subsystem: subsystem, category: "storage")
    /// Launch, version and the app's phases.
    public static let lifecycle = Logger(subsystem: subsystem, category: "lifecycle")
    /// Debug builds: how Rechercher's field opens.
    public static let search = Logger(subsystem: subsystem, category: "search")

    /// A saved file's content; `nil` when there is none, or when it cannot be read, which is logged
    /// as `name`, a fixed word.
    static func contents(of file: URL, as name: String) -> Data? {
        do {
            return try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        } catch {
            storage.error("\(name, privacy: .public) not read: \(code(of: error), privacy: .public)")
            return nil
        }
    }

    /// An error's domain and code, without its text or user info.
    public static func code(of error: any Error) -> String {
        let error = error as NSError
        return "\(error.domain) \(error.code)"
    }

    /// A decode failure's kind, the type asked for and the coding path, without the value or the
    /// decoder's description; any other error as `code(of:)`.
    public static func summary(of error: any Error) -> String {
        switch error as? DecodingError {
        case .typeMismatch(let type, let context)?: "typeMismatch \(type) at \(path(context.codingPath))"
        case .valueNotFound(let type, let context)?: "valueNotFound \(type) at \(path(context.codingPath))"
        case .keyNotFound(let key, let context)?: "keyNotFound at \(path(context.codingPath + [key]))"
        case .dataCorrupted(let context)?: "dataCorrupted at \(path(context.codingPath))"
        default: code(of: error)
        }
    }

    /// `meets.[3].name`. A dictionary's key is data (a merged diver's id), so only a type's own
    /// `CodingKeys` and an array's index are written; anything else is `*`.
    private static func path(_ keys: [any CodingKey]) -> String {
        if keys.isEmpty { return "(root)" }
        return keys.map { key in
            if String(describing: type(of: key)) == "CodingKeys" { return key.stringValue }
            if let index = key.intValue, key.stringValue == "Index \(index)" { return "[\(index)]" }
            return "*"
        }.joined(separator: ".")
    }
}
