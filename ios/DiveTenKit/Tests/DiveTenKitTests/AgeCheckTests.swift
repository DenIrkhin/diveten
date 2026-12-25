import Testing

@testable import DiveTenKit

/// The age ranges Apple's sandbox scenarios answer with (Settings > Developer > Sandbox Apple Account
/// > Manage > Age Assurance): under 13, 13-15, 16-17, and 18 or older.
private struct SandboxRange: Sendable {
    let lowerBound: Int?
    let upperBound: Int?
}

private let sandboxRanges = [
    SandboxRange(lowerBound: nil, upperBound: 12),
    SandboxRange(lowerBound: 13, upperBound: 15),
    SandboxRange(lowerBound: 16, upperBound: 17),
    SandboxRange(lowerBound: 18, upperBound: nil),
]

private struct Unavailable: Error {}

@MainActor
struct AgeCheckTests {
    @Test(arguments: sandboxRanges)
    fileprivate func whereALawAppliesAsksOnceWhateverTheAge(range: SandboxRange) async {
        let check = AgeCheck()
        var asks = 0
        for _ in 1...2 {
            await check.run {
                true
            } request: {
                asks += 1
                return range
            }
        }
        #expect(asks == 1)
    }

    @Test func whereNoLawAppliesNeverAsks() async {
        var asks = 0
        await AgeCheck().run {
            false
        } request: {
            asks += 1
        }
        #expect(asks == 0)
    }

    @Test func unknownEligibilityNeverAsks() async {
        var asks = 0
        await AgeCheck().run {
            throw Unavailable()
        } request: {
            asks += 1
        }
        #expect(asks == 0)
    }

    @Test func aFailedRequestIsNotRepeated() async {
        let check = AgeCheck()
        var asks = 0
        for _ in 1...2 {
            await check.run {
                true
            } request: {
                asks += 1
                throw Unavailable()
            }
        }
        #expect(asks == 1)
    }
}
