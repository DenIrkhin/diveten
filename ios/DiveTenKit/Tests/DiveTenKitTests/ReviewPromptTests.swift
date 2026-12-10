import Foundation
import Testing

@testable import DiveTenKit

private let toronto = TimeZone(identifier: "America/Toronto")!
private let vancouver = TimeZone(identifier: "America/Vancouver")!
private let paris = TimeZone(identifier: "Europe/Paris")!
private let version = "1.0.5"

/// An instant written in UTC, `YYYY-MM-DDTHH:MM:SSZ`.
private func at(_ text: String) -> Date {
    try! Date(text, strategy: .iso8601)
}

@Suite struct ReviewPromptTests {
    @Test func dayIsTheDateInTheZone() {
        let instant = at("2026-12-10T04:30:00Z")
        #expect(ReviewPrompt.day(of: instant, in: toronto) == "2026-12-09")
        #expect(ReviewPrompt.day(of: instant, in: paris) == "2026-12-10")
    }

    @Test func midnightStartsASecondDay() {
        var prompt = ReviewPrompt()
        _ = prompt.opened(at: at("2026-12-10T04:59:00Z"), in: toronto, version: version, signedInAt: nil)  // 23:59
        _ = prompt.opened(at: at("2026-12-10T05:01:00Z"), in: toronto, version: version, signedInAt: nil)  // 00:01
        #expect(prompt.days == ["2026-12-09", "2026-12-10"])
    }

    @Test func opensOnOneDayCountOnce() {
        var prompt = ReviewPrompt()
        for time in ["2026-12-09T13:00:00Z", "2026-12-09T20:00:00Z", "2026-12-10T02:00:00Z"] {
            let asks = prompt.opened(at: at(time), in: toronto, version: version, signedInAt: nil)
            #expect(!asks)
        }
        #expect(prompt.days == ["2026-12-09"])
    }

    @Test func aDaySeenInAnotherZoneCountsOnce() {
        var prompt = ReviewPrompt()
        _ = prompt.opened(at: at("2026-12-10T01:00:00Z"), in: toronto, version: version, signedInAt: nil)  // Dec 9, 20:00
        _ = prompt.opened(at: at("2026-12-10T06:30:00Z"), in: toronto, version: version, signedInAt: nil)  // Dec 10, 01:30
        _ = prompt.opened(at: at("2026-12-10T07:30:00Z"), in: vancouver, version: version, signedInAt: nil)  // Dec 9, 23:30
        #expect(prompt.days == ["2026-12-09", "2026-12-10"])
    }

    @Test func neverOnTheFirstDay() {
        var prompt = ReviewPrompt()
        let firstOpen = prompt.opened(at: at("2026-12-09T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!firstOpen)
        #expect(!prompt.asksOnFollow(at: at("2026-12-09T14:00:00Z"), version: version, signedInAt: nil))
        let laterOpen = prompt.opened(at: at("2026-12-09T22:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!laterOpen)
        #expect(!prompt.asksOnFollow(at: at("2026-12-09T22:05:00Z"), version: version, signedInAt: nil))
    }

    @Test func aFollowAsksFromTheSecondDay() {
        var prompt = ReviewPrompt()
        _ = prompt.opened(at: at("2026-12-09T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        let secondDayOpen = prompt.opened(at: at("2026-12-10T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!secondDayOpen)
        #expect(prompt.asksOnFollow(at: at("2026-12-10T13:05:00Z"), version: version, signedInAt: nil))
    }

    @Test func theThirdDayAsksAtItsFirstOpen() {
        var prompt = ReviewPrompt()
        let day1 = prompt.opened(at: at("2026-12-09T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!day1)
        let day2 = prompt.opened(at: at("2026-12-10T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!day2)
        let day3 = prompt.opened(at: at("2026-12-12T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(day3)
        let day3Again = prompt.opened(at: at("2026-12-12T18:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!day3Again)
        let day4 = prompt.opened(at: at("2026-12-13T13:00:00Z"), in: toronto, version: version, signedInAt: nil)
        #expect(!day4)
        #expect(prompt.days == ["2026-12-09", "2026-12-10", "2026-12-12"])
    }

    @Test func atMostOncePerVersion() {
        var prompt = ReviewPrompt(days: ["2026-12-09", "2026-12-10"])
        #expect(prompt.asksOnFollow(at: at("2026-12-10T13:00:00Z"), version: "1.0.5", signedInAt: nil))
        prompt.asked(in: "1.0.5")
        #expect(!prompt.asksOnFollow(at: at("2026-12-10T13:10:00Z"), version: "1.0.5", signedInAt: nil))
        let thirdDayOpen = prompt.opened(at: at("2026-12-11T13:00:00Z"), in: toronto, version: "1.0.5", signedInAt: nil)
        #expect(!thirdDayOpen)
        #expect(prompt.asksOnFollow(at: at("2026-12-12T13:00:00Z"), version: "1.0.6", signedInAt: nil))
    }

    @Test func quietForFiveMinutesAfterASignIn() {
        let signIn = at("2026-12-10T13:00:00Z")
        let prompt = ReviewPrompt(days: ["2026-12-09", "2026-12-10"])
        #expect(!prompt.asksOnFollow(at: signIn.addingTimeInterval(60), version: version, signedInAt: signIn))
        var third = ReviewPrompt(days: ["2026-12-08", "2026-12-09"])
        let thirdAsks = third.opened(at: signIn.addingTimeInterval(30), in: toronto, version: version, signedInAt: signIn)
        #expect(!thirdAsks)
    }

    @Test func keepsThreeDistinctDaysAndSurvivesSaving() throws {
        let prompt = ReviewPrompt(
            days: ["2026-12-01", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"], askedVersion: "1.0.4")
        #expect(prompt.days == ["2026-12-01", "2026-12-02", "2026-12-03"])
        let saved = try JSONEncoder().encode(prompt)
        #expect(try JSONDecoder().decode(ReviewPrompt.self, from: saved) == prompt)
    }
}
