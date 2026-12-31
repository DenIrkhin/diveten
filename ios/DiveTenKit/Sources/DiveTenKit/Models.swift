import Foundation

/// A string enum that never fails to decode: an unknown value becomes `fallback`.
public protocol FallbackDecodable: RawRepresentable, Decodable where RawValue == String {
    static var fallback: Self { get }
}

extension FallbackDecodable {
    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .fallback
    }
}

public enum Sex: String, Sendable, Equatable, FallbackDecodable {
    case female = "F", male = "M", mixed = "X", unknown
    public static var fallback: Sex { .unknown }
}

public enum EntryStatus: String, Sendable, Equatable, FallbackDecodable {
    case ranked, exhibition, visitor, unknown
    public static var fallback: EntryStatus { .unknown }
}

public enum CalendarSection: String, Sendable, Equatable, FallbackDecodable {
    case provincial, other, regional, unknown
    public static var fallback: CalendarSection { .unknown }
}

/// A meet's level, as `/api/v1/meets` sends it (`worker/app/level.ts`); a new value decodes to `unknown`.
public enum MeetLevel: String, Sendable, Equatable, FallbackDecodable {
    case regional, provincial, national, international, unknown
    public static var fallback: MeetLevel { .unknown }
}

public struct Info: Decodable, Sendable, Equatable {
    public let apiVersion: Int
    public let signedInAs: String?
    /// The province codes this account may pick (`Province.offered`); Quebec alone for the public.
    public let provinces: [String]?
}

public struct MeetListItem: Decodable, Sendable, Equatable {
    public let slug: String
    public let name: String
    public let venue: String?
    public let city: String?
    public let startDate: String?
    public let endDate: String?
    public let eventCount: Int
    public let athleteCount: Int
    /// `nil` for a meet with no level, and in a reply saved before the key existed.
    public let level: MeetLevel?
}

public struct MeetsReply: Decodable, Sendable, Equatable {
    public let meets: [MeetListItem]
}

public struct MeetDetail: Decodable, Sendable, Equatable {
    public let slug: String
    public let name: String
    public let venue: String?
    public let city: String?
    public let startDate: String?
    public let endDate: String?
    public let sourceUrl: String
}

public struct EventItem: Decodable, Sendable, Equatable {
    public let ordinal: Int
    public let title: String
    public let sex: Sex?
    public let ageGroup: String
    public let apparatus: String?
    public let round: String?
    public let entryCount: Int
}

public struct MeetReply: Decodable, Sendable, Equatable {
    public let meet: MeetDetail
    public let events: [EventItem]
}

public struct EventDetail: Decodable, Sendable, Equatable {
    public let ordinal: Int
    public let title: String
    public let sex: Sex?
    public let ageGroup: String
    public let apparatus: String?
    public let round: String?
}

public struct AthleteRef: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
}

public struct EntryItem: Decodable, Sendable, Equatable {
    public let ordinal: Int
    public let rank: Int?
    public let total: Double
    public let carriedTotal: Double?
    public let status: EntryStatus
    public let club: String?
    public let clubId: String?
    /// `false`: the booklet prints this entry only in the final standings, so it has no dives. `nil` in a reply saved before the key existed counts as `true`.
    public let hasDives: Bool?
    public let divers: [AthleteRef]
}

public struct EventReply: Decodable, Sendable, Equatable {
    public let event: EventDetail
    public let entries: [EntryItem]
}

public struct Dive: Decodable, Sendable, Equatable {
    public let round: Int
    public let code: String
    public let height: String?
    public let diverPositions: [Int]?
    public let dd: Double
    public let scores: [Double]
    public let penalty: Double?
    public let points: Double
    public let runningTotal: Double
    public let rankAfter: Int?
    public let performed: Bool
}

public struct EntryReply: Decodable, Sendable, Equatable {
    public let event: EventDetail
    public let entry: EntryItem
    public let dives: [Dive]
    /// The divers whose best total this entry holds. `nil` in a reply saved before the key existed.
    public let personalBests: [EntryPersonalBest]?
}

public struct EntryPersonalBest: Decodable, Sendable, Equatable {
    public let athleteId: String
    /// The number of dives of the totals compared.
    public let dives: Int
}

/// A dive number's group, or its take-off direction (`worker/dive-code.ts`); a new value decodes to
/// `unknown`.
public enum DiveGroup: String, Sendable, Equatable, FallbackDecodable {
    case forward, back, reverse, inward, twisting, armstand, unknown
    public static var fallback: DiveGroup { .unknown }
}

/// What a World Aquatics dive number says about the dive; its position is the code's last letter
/// (`DiveNames.position`).
public struct DecodedDive: Decodable, Sendable, Equatable {
    public let group: DiveGroup
    /// `nil` for the armstand dive without a somersault (600).
    public let direction: DiveGroup?
    public let flying: Bool
    public let somersaults: Double
    public let twists: Double
}

/// One dive of a code; a synchro pair's code has two.
public struct DivePart: Decodable, Sendable, Equatable {
    public let code: String
    /// `nil` for a number outside World Aquatics' groups.
    public let decoded: DecodedDive?
}

/// A DD booklets print, and the number of dives that carry it.
public struct DiveDd: Decodable, Sendable, Equatable {
    public let dd: Double
    public let count: Int
}

public struct BoardDds: Decodable, Sendable, Equatable {
    /// `1M`, `10M`.
    public let height: String
    public let values: [DiveDd]
}

public struct DiveBoardRecord: Decodable, Sendable, Equatable {
    /// `nil` for a platform dive whose booklet prints no height.
    public let height: String?
    public let count: Int
    public let best: Double
    public let average: Double
}

/// A diver's performed dives of one code.
public struct DiverDiveRecord: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let count: Int
    /// `nil` when `count` is 0, as is `average`.
    public let best: Double?
    public let average: Double?
    public let heights: [DiveBoardRecord]
}

public struct DiveReply: Decodable, Sendable, Equatable {
    public let code: String
    public let parts: [DivePart]
    public let dd: [BoardDds]
    public let athletes: [DiverDiveRecord]
}

public struct CalendarSeason: Decodable, Sendable, Equatable {
    public let season: String
    public let sourceUrl: String
    public let updatedAt: String
}

public struct CalendarLink: Decodable, Sendable, Equatable {
    public let label: String
    public let url: String
}

public struct CalendarEntry: Decodable, Sendable, Equatable {
    public let position: Int
    public let section: CalendarSection
    public let title: String
    public let dateText: String?
    public let startDate: String?
    public let endDate: String?
    public let place: String?
    public let sportityCode: String?
    public let links: [CalendarLink]
}

public struct CalendarReply: Decodable, Sendable, Equatable {
    public let season: CalendarSeason?
    public let entries: [CalendarEntry]
}

/// A name search result: the diver and the club the web's search shows beside the name.
public struct AthleteSearchItem: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    /// `nil` for a diver with no club, and in a reply saved before the key existed.
    public let club: String?
}

public struct AthleteSearchReply: Decodable, Sendable, Equatable {
    public let athletes: [AthleteSearchItem]
    public let hasMore: Bool
}

/// The answer Rechercher shows for a name search: the server's reply, or, when the network failed, the
/// matches from the diver list kept on the device (`offline`).
public struct AthleteSearchAnswer: Sendable, Equatable {
    public let reply: AthleteSearchReply
    /// `nil` for the server's answer.
    public let offline: OfflineSearch?
}

/// Where an offline search's answer came from.
public enum OfflineSearch: Sendable, Equatable {
    /// The saved diver list, built on the server at `generatedAt`.
    case list(generatedAt: Date)
    /// No diver list is saved on this device.
    case noList
}

/// `GET /api/v1/athletes/index`: the web's stored diver list (`worker/app/data.ts`, `DIVER_INDEX`).
public struct DiverIndex: Decodable, Sendable, Equatable {
    /// When the server built the list: ISO 8601 UTC with milliseconds.
    public let generatedAt: String
    public let divers: [DiverIndexItem]
}

/// One diver of the list, sent as the array `[id, name, club, [normalized aliases]]`.
public struct DiverIndexItem: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let club: String?
    public let aliases: [String]

    public init(from decoder: any Decoder) throws {
        var container = try decoder.unkeyedContainer()
        id = try container.decode(String.self)
        name = try container.decode(String.self)
        club = try container.decodeNil() ? nil : try container.decode(String.self)
        aliases = try container.decode([String].self)
    }
}

public struct MeetRef: Decodable, Sendable, Equatable {
    public let slug: String
    public let name: String
    public let startDate: String?
    public let endDate: String?
}

public struct ResultEntry: Decodable, Sendable, Equatable {
    public let ordinal: Int
    public let rank: Int?
    public let total: Double
    public let status: EntryStatus
    public let club: String?
    public let clubId: String?
    /// `false`: the booklet prints this entry only in the final standings, so it has no dives. `nil` in a reply saved before the key existed counts as `true`.
    public let hasDives: Bool?
}

public struct AthleteResult: Decodable, Sendable, Equatable {
    public let meet: MeetRef
    public let event: EventDetail
    public let entry: ResultEntry
}

public struct FollowedResult: Decodable, Sendable, Equatable {
    public let athlete: AthleteRef
    public let result: AthleteResult
}

public struct LatestResultsReply: Decodable, Sendable, Equatable {
    public let results: [FollowedResult]
    public let merged: [String: String]
}

public struct AthleteReply: Decodable, Sendable, Equatable {
    public let athlete: AthleteRef
    public let results: [AthleteResult]
    /// The progress chart's lines; `nil` in a copy saved before the server sent them.
    public let progress: [ProgressSeries]?
}

/// One line of the progress chart: results that compare (board, event kind, age group, number of
/// dives and dive heights), oldest first.
public struct ProgressSeries: Decodable, Sendable, Equatable {
    public let board: String
    public let mixed: Bool
    public let dives: Int
    public let heights: [String]
    /// The age group compared; the event's own can be empty.
    public let ageGroup: String
    public let results: [AthleteResult]
}

/// 1 plus the number of higher totals among `of` results; equal totals share a place.
public struct Place: Decodable, Sendable, Equatable {
    public let place: Int
    public let of: Int
    public let tied: Bool
}

public struct ClubPlace: Decodable, Sendable, Equatable {
    public let name: String
    public let place: Int
    public let of: Int
    public let tied: Bool
}

/// `GET /api/v1/athletes/{id}/places/{slug}/{event}/{entry}`: the places of one comparable total.
public struct PlaceReply: Decodable, Sendable, Equatable {
    public let athlete: AthleteRef
    public let total: BestTotal
    public let ageGroup: Place
    /// `nil`: the result names no club.
    public let club: ClubPlace?
}

/// The best total of one board, event kind, age group, number of dives and dive heights.
public struct BestTotal: Decodable, Sendable, Equatable {
    /// The board it is listed under: synchro with the height it is dived from.
    public let board: String
    /// A mixed synchro event, its own event kind.
    public let mixed: Bool
    public let dives: Int
    /// The heights dived from ("5M"); empty on a board that prints none.
    public let heights: [String]
    /// The age group compared; the event's own can be empty.
    public let ageGroup: String
    public let city: String?
    public let result: AthleteResult
}

/// The best score of one dive code on one board and height.
public struct BestDive: Decodable, Sendable, Equatable {
    public let board: String
    public let code: String
    public let height: String?
    public let points: Double
    public let result: AthleteResult
}

public struct BestsPeriod: Decodable, Sendable, Equatable {
    /// `nil`: all time.
    public let year: Int?
    public let totals: [BestTotal]
    public let dives: [BestDive]
}

/// `GET /api/v1/athletes/{id}/personal-bests`: all time first, then each year, newest first.
public struct PersonalBestsReply: Decodable, Sendable, Equatable {
    public let athlete: AthleteRef
    public let periods: [BestsPeriod]
}

/// The first diver's best total, then the second's, on one board, event kind, age group, number of
/// dives and dive heights; `nil` where a diver has none.
public struct ComparedTotals: Decodable, Sendable, Equatable {
    public let totals: [BestTotal?]
}

public struct ComparedSeason: Decodable, Sendable, Equatable {
    /// `2025-2026`, from September 1.
    public let season: String
    public let personalBests: [ComparedTotals]
}

public struct MedalCount: Decodable, Sendable, Equatable {
    public let gold: Int
    public let silver: Int
    public let bronze: Int
}

public struct ComparedMedals: Decodable, Sendable, Equatable {
    public let apparatus: String?
    public let mixed: Bool
    public let counts: [MedalCount]
}

public struct ComparedEvent: Decodable, Sendable, Equatable {
    public let event: EventDetail
    /// The first diver's entries in this event, then the second's; empty where a diver did not dive it.
    public let entries: [[ResultEntry]]
}

public struct ComparedMeet: Decodable, Sendable, Equatable {
    public let meet: MeetRef
    public let events: [ComparedEvent]
}

/// `GET /api/v1/athletes/{id}/compare/{otherId}`: two divers side by side.
public struct CompareReply: Decodable, Sendable, Equatable {
    public let athletes: [AthleteRef]
    public let personalBests: [ComparedTotals]
    public let seasons: [ComparedSeason]
    public let medals: [ComparedMedals]
    public let meets: [ComparedMeet]
}

public struct ClubItem: Decodable, Sendable, Equatable {
    public let id: String
    public let code: String
    public let name: String
    public let athleteCount: Int
    public let meetCount: Int
}

public struct ClubsReply: Decodable, Sendable, Equatable {
    public let clubs: [ClubItem]
}

public struct ClubAthlete: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let latestMeet: MeetRef
}

public struct ClubMeet: Decodable, Sendable, Equatable {
    public let slug: String
    public let name: String
    public let venue: String?
    /// `nil` also in a reply saved before the key existed.
    public let city: String?
    public let startDate: String?
    public let endDate: String?
}

/// Places 1 to 3 in deciding rounds.
public struct Medals: Decodable, Sendable, Equatable {
    public let gold: Int
    public let silver: Int
    public let bronze: Int
}

public struct ClubSeason: Decodable, Sendable, Equatable {
    public let season: String
    public let meetCount: Int
    public let athleteCount: Int
    public let medals: Medals
}

public struct ClubAgeGroup: Decodable, Sendable, Equatable {
    public let ageGroup: String
    public let athleteCount: Int
}

public struct ClubBestAthlete: Decodable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let medals: Medals
}

public struct ClubBestBoard: Decodable, Sendable, Equatable {
    public let apparatus: String
    public let athletes: [ClubBestAthlete]
}

/// One ranked diver, or the two divers of a synchro pair.
public struct RankingRow: Decodable, Sendable, Equatable {
    /// Equal totals share a rank; the next one skips it.
    public let rank: Int
    public let athletes: [AthleteRef]
    public let total: Double
    public let city: String?
    public let result: AthleteResult
}

/// Totals that compare with each other, best first: one sex, board, event kind, age group, number
/// of dives and dive heights.
public struct RankingList: Decodable, Sendable, Equatable {
    public let sex: Sex?
    public let apparatus: String
    public let mixed: Bool
    public let ageGroup: String
    public let dives: Int
    public let heights: [String]
    public let rows: [RankingRow]
}

/// `GET /api/v1/rankings`: the season ranking. `season` is `nil` when no meet has a date.
public struct RankingsReply: Decodable, Sendable, Equatable {
    public let season: String?
    /// Newest first.
    public let seasons: [String]
    public let lists: [RankingList]
}

public struct ClubReply: Decodable, Sendable, Equatable {
    public let club: ClubItem
    public let athletes: [ClubAthlete]
    public let meets: [ClubMeet]
    // The aggregates: `nil` in a reply saved before the keys existed.
    public let medals: Medals?
    public let seasons: [ClubSeason]?
    public let ageGroups: [ClubAgeGroup]?
    public let bestByApparatus: [ClubBestBoard]?
    /// The club's best result in each list ("best in DiveTen").
    public let bestInDiveTen: [RankingList]?
}

public struct ErrorBody: Decodable, Sendable, Equatable {
    public let error: String
}

enum DiveTenJSON {
    static let decoder = JSONDecoder()
}
