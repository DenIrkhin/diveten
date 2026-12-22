import Foundation
import Testing

@testable import DiveTenKit

private func id(_ n: Int) -> String {
    "00000000-0000-4000-8000-" + String(format: "%012x", n)
}

@Suite struct FollowListTests {
    @Test func newestFirst() {
        var list = FollowList()
        list.follow(id(1))
        list.follow(id(2))
        #expect(list.ids == [id(2), id(1)])
        list.follow(id(1))
        #expect(list.ids == [id(1), id(2)])
    }

    @Test func keepsThirty() {
        var list = FollowList()
        for n in 1...31 { list.follow(id(n)) }
        #expect(list.ids.count == 30)
        #expect(list.ids.first == id(31))
        #expect(!list.contains(id(1)))
        #expect(list.contains(id(2)))
    }

    @Test func unfollowAndContains() {
        var list = FollowList(ids: [id(1), id(2)])
        list.unfollow(id(1).uppercased())
        #expect(list.ids == [id(2)])
        #expect(list.contains(id(2).uppercased()))
        #expect(!list.contains(id(1)))
    }

    @Test func invalidIdChangesNothing() {
        var list = FollowList(ids: [id(1)])
        list.follow("not-a-uuid")
        #expect(list.ids == [id(1)])
    }

    @Test func idsAreLowerCase() {
        var list = FollowList()
        list.follow(id(10).uppercased())
        #expect(list.ids == [id(10)])
        #expect(list.ids[0] == list.ids[0].lowercased())
    }

    @Test func initDropsInvalidAndRepeated() {
        let list = FollowList(ids: [id(1), "nope", id(1).uppercased(), id(2)])
        #expect(list.ids == [id(1), id(2)])
        #expect(FollowList(ids: (1...40).map(id)).ids.count == 30)
    }

    @Test func mergesMapAndDeduplicate() {
        var list = FollowList(ids: [id(1), id(2), id(3)])
        list.applyMerges([id(1): id(3)])
        #expect(list.ids == [id(3), id(2)])
    }

    @Test func pickKeepsFollowOrderAndSkipsUnknown() {
        let list = FollowList(ids: [id(10), id(3), id(1)])
        let picked = list.pick([id(1), id(2), id(10).uppercased()], id: { $0 })
        #expect(picked == [id(10).uppercased(), id(1)])
    }

    @Test func codableRoundTrip() throws {
        let list = FollowList(ids: [id(5), id(4)])
        let data = try JSONEncoder().encode(list)
        #expect(try JSONDecoder().decode(FollowList.self, from: data) == list)
    }
}
