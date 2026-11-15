import Foundation
import Synchronization
import Testing

@testable import DiveTenKit

private final class Clock: Sendable {
    private let seconds = Mutex<TimeInterval>(1_790_000_000)

    var now: Date { Date(timeIntervalSince1970: seconds.withLock { $0 }) }
    func set(_ value: TimeInterval) { seconds.withLock { $0 = value } }
}

private func makeStore(limit: Int = 200, clock: Clock = Clock()) -> (OfflineStore, URL) {
    let folder = FileManager.default.temporaryDirectory.appending(path: "diveten-store-\(UUID().uuidString)")
    return (OfflineStore(folder: folder, limit: limit, now: { clock.now }), folder)
}

@Suite struct OfflineStoreTests {
    @Test func saveThenLoad() throws {
        let clock = Clock()
        let (store, folder) = makeStore(clock: clock)
        defer { try? FileManager.default.removeItem(at: folder) }
        #expect(FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) == false)

        let bytes = Data("{\"a\":1}".utf8)
        try store.save(bytes, for: "api/v1/meets")
        #expect(FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)))
        let loaded = try #require(store.load(for: "api/v1/meets"))
        #expect(loaded.data == bytes)
        #expect(abs(loaded.savedAt.timeIntervalSince(clock.now)) < 0.001)
    }

    @Test func unknownKeyIsNil() {
        let (store, folder) = makeStore()
        defer { try? FileManager.default.removeItem(at: folder) }
        #expect(store.load(for: "nothing") == nil)
    }

    @Test func removeDeletes() throws {
        let (store, folder) = makeStore()
        defer { try? FileManager.default.removeItem(at: folder) }
        try store.save(Data("x".utf8), for: "k")
        store.remove(for: "k")
        #expect(store.load(for: "k") == nil)
        store.remove(for: "k")
    }

    @Test func removeAllDeletesEverySavedReply() throws {
        let (store, folder) = makeStore()
        defer { try? FileManager.default.removeItem(at: folder) }
        try store.save(Data("a".utf8), for: "api/v1/meets")
        try store.save(Data("b".utf8), for: "api/v1/clubs")
        store.removeAll()
        #expect(store.load(for: "api/v1/meets") == nil)
        #expect(store.load(for: "api/v1/clubs") == nil)
        #expect(FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) == false)
        store.removeAll()
        try store.save(Data("c".utf8), for: "api/v1/meets")
        #expect(store.load(for: "api/v1/meets")?.data == Data("c".utf8))
    }

    @Test func keepsTheNewestFiles() throws {
        let clock = Clock()
        let (store, folder) = makeStore(limit: 3, clock: clock)
        defer { try? FileManager.default.removeItem(at: folder) }
        let t = clock.now.timeIntervalSince1970
        for (n, key) in ["k1", "k2", "k3", "k4"].enumerated() {
            clock.set(t + Double(n))
            try store.save(Data(key.utf8), for: key)
        }
        #expect(store.load(for: "k1") == nil)
        #expect(store.load(for: "k2") != nil)
        #expect(store.load(for: "k3") != nil)
        #expect(store.load(for: "k4") != nil)
    }

    @Test func savingAgainRefreshesAKey() throws {
        let clock = Clock()
        let (store, folder) = makeStore(limit: 3, clock: clock)
        defer { try? FileManager.default.removeItem(at: folder) }
        let t = clock.now.timeIntervalSince1970
        for (n, key) in ["k1", "k2", "k3", "k4"].enumerated() {
            clock.set(t + Double(n))
            try store.save(Data(key.utf8), for: key)
        }
        clock.set(t + 4)
        try store.save(Data("k2".utf8), for: "k2")
        clock.set(t + 5)
        try store.save(Data("k5".utf8), for: "k5")
        #expect(store.load(for: "k2") != nil)
        #expect(store.load(for: "k3") == nil)
        #expect(store.load(for: "k4") != nil)
        #expect(store.load(for: "k5") != nil)
    }

    @Test func defaultLimitIsTheWebsPageCap() {
        #expect(OfflineStore.defaultLimit == 200)
    }
}
