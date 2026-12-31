import Foundation
import os

/// The diver list kept on the device for offline name search (`GET /api/v1/athletes/index`): one
/// file, its modification date the time it was saved. The app keeps it in its caches beside the
/// offline replies' folder, not inside it, so their 200-file cap never deletes it.
public struct DiverIndexStore: Sendable {
    /// How long a saved list is used before the next download: a day, as the web's
    /// `INDEX_MAX_AGE_MS` (`web/public/app.js:15`).
    public static let maxAge: TimeInterval = 24 * 60 * 60

    public let file: URL
    let now: @Sendable () -> Date

    public init(file: URL, now: @escaping @Sendable () -> Date = { Date() }) {
        self.file = file
        self.now = now
    }

    /// The saved list and its dates; `nil` when no file is saved, or when it does not decode or its
    /// `generatedAt` does not parse.
    public func load() -> SavedDiverIndex? {
        guard let data = Log.contents(of: file, as: "saved diver list"),
            let savedAt = savedAt()
        else { return nil }
        do {
            let index = try DiveTenJSON.decoder.decode(DiverIndex.self, from: data)
            guard let generatedAt = DiverIndex.date(index.generatedAt) else {
                Log.decoding.error("saved diver list: generatedAt does not parse")
                return nil
            }
            return SavedDiverIndex(index: index, generatedAt: generatedAt, savedAt: savedAt)
        } catch {
            Log.decoding.error("saved diver list: \(Log.summary(of: error), privacy: .public)")
            return nil
        }
    }

    /// Writes the reply as it came, atomically, and dates the file `now()`.
    public func save(_ data: Data) throws {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
        try fileManager.setAttributes([.modificationDate: now()], ofItemAtPath: file.path(percentEncoded: false))
    }

    public func remove() {
        try? FileManager.default.removeItem(at: file)
    }

    /// True when no list is saved, or its file date is `maxAge` or more before `now()`, or after
    /// `now()`. Reads only the file's date.
    func needsRefresh() -> Bool {
        guard let savedAt = savedAt() else { return true }
        let age = now().timeIntervalSince(savedAt)
        return age < 0 || age >= Self.maxAge
    }

    private func savedAt() -> Date? {
        let attributes = try? FileManager.default.attributesOfItem(atPath: file.path(percentEncoded: false))
        return attributes?[.modificationDate] as? Date
    }
}

/// A saved diver list, when the server built it, and when this device saved it.
public struct SavedDiverIndex: Sendable, Equatable {
    public let index: DiverIndex
    public let generatedAt: Date
    public let savedAt: Date
}

extension DiverIndex {
    /// The most names one search shows, as the server (`SEARCH_LIMIT`, `worker/api/v1.ts:42`) and
    /// the web's offline search (`RESULT_LIMIT`, `web/public/app.js:16`).
    static let searchLimit = 50

    /// `generatedAt` as a date: `Date.toISOString()`'s format, with milliseconds.
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text)
    }

    /// The web's offline search (`web/public/app.js:73-113`): divers with an alias that contains the
    /// normalized query, in the list's order, 50 at most, `hasMore` when there are more. A query
    /// under 2 letters finds no one.
    func search(_ query: String) -> AthleteSearchReply {
        let normalized = normalizeName(query)
        guard normalized.count >= AthleteSearch.minimumLength else {
            return AthleteSearchReply(athletes: [], hasMore: false)
        }
        var athletes: [AthleteSearchItem] = []
        for diver in divers where diver.aliases.contains(where: { $0.contains(normalized) }) {
            if athletes.count == Self.searchLimit {
                return AthleteSearchReply(athletes: athletes, hasMore: true)
            }
            athletes.append(AthleteSearchItem(id: diver.id, name: diver.name, club: diver.club))
        }
        return AthleteSearchReply(athletes: athletes, hasMore: false)
    }
}
