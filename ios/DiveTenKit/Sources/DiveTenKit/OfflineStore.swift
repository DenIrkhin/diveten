import CryptoKit
import Foundation

public struct SavedReply: Sendable, Equatable {
    public let data: Data
    public let savedAt: Date
}

/// The last good replies on disk, like the web service worker's page copies.
public struct OfflineStore: Sendable {
    /// The web's page cap (`web/public/sw.js`).
    public static let defaultLimit = 200

    public let folder: URL
    public let limit: Int
    let now: @Sendable () -> Date

    public init(
        folder: URL, limit: Int = OfflineStore.defaultLimit, now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.folder = folder
        self.limit = limit
        self.now = now
    }

    public func save(_ data: Data, for key: String) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = url(for: key)
        try data.write(to: file, options: .atomic)
        try fileManager.setAttributes([.modificationDate: now()], ofItemAtPath: file.path(percentEncoded: false))
        try prune()
    }

    public func load(for key: String) -> SavedReply? {
        let file = url(for: key)
        guard let data = Log.contents(of: file, as: "saved reply"),
            let attributes = try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false)),
            let savedAt = attributes[.modificationDate] as? Date
        else { return nil }
        return SavedReply(data: data, savedAt: savedAt)
    }

    public func remove(for key: String) {
        try? FileManager.default.removeItem(at: url(for: key))
    }

    /// Deletes every saved reply, with the folder; a later `save` makes the folder again.
    public func removeAll() {
        try? FileManager.default.removeItem(at: folder)
    }

    private func url(for key: String) -> URL {
        let digest = SHA256.hash(data: Data(key.utf8))
        let name = digest.map { String(format: "%02x", $0) }.joined()
        return folder.appending(path: "\(name).json")
    }

    /// Keeps the newest `limit` files (ties by name) and deletes the rest.
    private func prune() throws {
        let fileManager = FileManager.default
        let names = try fileManager.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
            .filter { $0.hasSuffix(".json") }
        var dated: [(name: String, date: Date)] = []
        for name in names {
            let path = folder.appending(path: name).path(percentEncoded: false)
            let date = (try? fileManager.attributesOfItem(atPath: path)[.modificationDate] as? Date) ?? .distantPast
            dated.append((name, date))
        }
        dated.sort { $0.date == $1.date ? $0.name < $1.name : $0.date > $1.date }
        for old in dated.dropFirst(max(limit, 0)) {
            try? fileManager.removeItem(at: folder.appending(path: old.name))
        }
    }
}
