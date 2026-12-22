import Foundation

/// The divers or the clubs a family follows, newest first, with the web's rules (`worker/app/follow.ts`).
public struct FollowList: Codable, Equatable, Sendable {
    public static let limit = 30

    public private(set) var ids: [String]

    public init(ids: [String] = []) {
        self.ids = Self.clean(ids)
    }

    public mutating func follow(_ id: String) {
        guard Self.isValid(id) else { return }
        let id = id.lowercased()
        ids = Array(([id] + ids.filter { $0 != id }).prefix(Self.limit))
    }

    public mutating func unfollow(_ id: String) {
        let id = id.lowercased()
        ids.removeAll { $0 == id }
    }

    public func contains(_ id: String) -> Bool {
        ids.contains(id.lowercased())
    }

    /// The items of `all` this list follows, in the list's order; an id with no item is left out.
    public func pick<Item>(_ all: [Item], id: (Item) -> String) -> [Item] {
        ids.compactMap { followed in all.first { id($0).caseInsensitiveCompare(followed) == .orderedSame } }
    }

    public mutating func applyMerges(_ merged: [String: String]) {
        ids = Self.clean(ids.map { merged[$0] ?? $0 })
    }

    private static func isValid(_ id: String) -> Bool {
        UUID(uuidString: id) != nil
    }

    private static func clean(_ ids: [String]) -> [String] {
        var seen = Set<String>()
        var kept: [String] = []
        for id in ids where isValid(id) {
            let lowered = id.lowercased()
            if seen.insert(lowered).inserted { kept.append(lowered) }
            if kept.count == limit { break }
        }
        return kept
    }
}
