import DiveTenKit
import Foundation
import WidgetKit

/// What one result shows, in the app's language: what the public results show.
struct ResultCard {
    let name: String
    let event: String
    let meet: String
    let date: String
    let rank: String
    let points: String
    /// Where a tap goes (`ResultLink`).
    let url: URL?

    /// Shown redacted while the widget loads.
    static let placeholder = ResultCard(
        name: "———— ————", event: "———— — ——", meet: "——————————", date: "—— ———— ————", rank: "——",
        points: "———", url: nil)
}

extension ResultCard {
    init(_ followed: FollowedResult, lang: Lang) {
        let fr = lang == .fr
        let result = followed.result
        var event = EventText.label(result.event, lang: lang)
        if result.event.apparatus == "team", let club = result.entry.club { event += " · \(club)" }
        var rank = ""
        if result.entry.status == .exhibition {
            rank = fr ? "Hors concours" : "Exhibition"
        } else if let place = result.entry.rank {
            rank = fr ? "Rang \(place)" : "Rank \(place)"
            if result.entry.status == .visitor { rank += fr ? " · Visiteur" : " · Visitor" }
        }
        self.init(
            name: followed.athlete.name,
            event: event,
            meet: result.meet.name,
            date: DateText.range(result.meet.startDate, result.meet.endDate, lang: lang)
                ?? (fr ? "Date inconnue" : "Date unknown"),
            rank: rank,
            points: String(format: "%.2f pts", result.entry.total),
            url: ResultLink(result).url)
    }
}

struct ResultTimelineEntry: TimelineEntry {
    enum Content {
        case result(ResultCard)
        case chooseDiver, signIn, noResult
        case failed(APIError)
    }

    let date: Date
    let lang: Lang
    let content: Content
}

/// The widget's requests. It keeps its own last replies, in the extension's caches, so offline it
/// shows the result it showed before.
enum WidgetAPI {
    static let store = OfflineStore(
        folder: URL.cachesDirectory.appending(path: "replies", directoryHint: .isDirectory), limit: 10)

    /// `province`: where the name search looks.
    static func client(province: Province = .qc) -> APIClient {
        let token = Keychain.readToken()
        let isOpen = Keychain.readWidgetSettings().open == true
        #if DEBUG
        if let token, token.hasPrefix(Keychain.widgetFixturesPrefix) {
            let fixtures = URL(filePath: String(token.dropFirst(Keychain.widgetFixturesPrefix.count)))
            let files = SampleData.transport { try Data(contentsOf: fixtures.appending(path: $0)) }
            return APIClient(baseURL: Site.url, token: token, province: province, transport: files, store: store)
        }
        #endif
        return APIClient(baseURL: Site.url, token: token, isOpen: isOpen, province: province, store: store)
    }
}

/// The latest result of the chosen diver, or with none chosen, of the diver followed last. Asks again
/// after 6 hours; the app reloads it on a sign-in, a sign-out or a change of the followed divers.
struct ResultProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> ResultTimelineEntry {
        ResultTimelineEntry(date: .now, lang: .chosen("system"), content: .result(.placeholder))
    }

    func snapshot(for configuration: SelectDiverIntent, in context: Context) async -> ResultTimelineEntry {
        await entry(for: configuration)
    }

    func timeline(for configuration: SelectDiverIntent, in context: Context) async -> Timeline<ResultTimelineEntry> {
        Timeline(entries: [await entry(for: configuration)], policy: .after(.now.addingTimeInterval(6 * 60 * 60)))
    }

    private func entry(for configuration: SelectDiverIntent) async -> ResultTimelineEntry {
        let settings = Keychain.readWidgetSettings()
        let lang = Lang.chosen(settings.language)
        let content = await content(diver: configuration.diver?.diverID ?? settings.follows.first, lang: lang)
        return ResultTimelineEntry(date: .now, lang: lang, content: content)
    }

    private func content(diver: String?, lang: Lang) async -> ResultTimelineEntry.Content {
        let client = WidgetAPI.client()
        // Signed out: nothing read with the old sign-in stays on the device, as in the app.
        guard client.token != nil || client.isOpen else {
            WidgetAPI.store.removeAll()
            return .signIn
        }
        guard let diver else { return .chooseDiver }
        do {
            guard let followed = try await client.latestResults(for: [diver]).value.results.first else {
                return .noResult
            }
            return .result(ResultCard(followed, lang: lang))
        } catch APIError.signInNeeded {
            return .signIn
        } catch let error as APIError {
            return .failed(error)
        } catch {
            return .failed(.unreachable)
        }
    }
}
