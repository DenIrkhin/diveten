import Foundation

/// When the app asks for an App Store rating with Apple's prompt: on a follow once the app has been
/// opened on 2 distinct days, or at the first open of its 3rd distinct day. Never on the first day,
/// never within `quietAfterSignIn` of a sign-in, at most once per app version. A day of use is the
/// device's calendar day at the open. Apple also shows its prompt at most 3 times a year per person.
public struct ReviewPrompt: Codable, Equatable, Sendable {
    /// The 3rd distinct day of use asks, so no more days are kept.
    public static let keptDays = 3
    /// No prompt this long after a sign-in finished.
    public static let quietAfterSignIn: TimeInterval = 5 * 60
    /// Apple's prompt shows this long after the moment that asked, so it never covers that tap.
    public static let delay: Duration = .seconds(2)

    /// The distinct days the app was opened, `YYYY-MM-DD` in the time zone of the open, in the order
    /// first seen; at most `keptDays`.
    public private(set) var days: [String]
    /// The app version it last asked in; nil before the first ask.
    public private(set) var askedVersion: String?

    public init(days: [String] = [], askedVersion: String? = nil) {
        var kept: [String] = []
        for day in days where !kept.contains(day) && kept.count < Self.keptDays {
            kept.append(day)
        }
        self.days = kept
        self.askedVersion = askedVersion
    }

    /// `date`'s calendar day in `timeZone`, `YYYY-MM-DD`.
    public static func day(of date: Date, in timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// Records an open of the app at `now` in `timeZone`. True when this open is the first on the 3rd
    /// distinct day of use, the app has not asked in `version`, and no sign-in finished within
    /// `quietAfterSignIn` (`signedInAt`).
    public mutating func opened(at now: Date, in timeZone: TimeZone, version: String, signedInAt: Date?) -> Bool {
        let day = Self.day(of: now, in: timeZone)
        guard !days.contains(day), days.count < Self.keptDays else { return false }
        days.append(day)
        return days.count == Self.keptDays && mayAsk(at: now, version: version, signedInAt: signedInAt)
    }

    /// True when a follow at `now` asks: the app was opened on 2 distinct days or more, it has not
    /// asked in `version`, and no sign-in finished within `quietAfterSignIn`.
    public func asksOnFollow(at now: Date, version: String, signedInAt: Date?) -> Bool {
        days.count >= 2 && mayAsk(at: now, version: version, signedInAt: signedInAt)
    }

    /// Keeps that the app asked in `version`.
    public mutating func asked(in version: String) {
        askedVersion = version
    }

    private func mayAsk(at now: Date, version: String, signedInAt: Date?) -> Bool {
        guard askedVersion != version else { return false }
        guard let signedInAt else { return true }
        return now.timeIntervalSince(signedInAt) >= Self.quietAfterSignIn
    }
}
