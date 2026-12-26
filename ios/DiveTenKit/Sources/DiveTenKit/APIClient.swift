import Foundation

enum Route: Equatable, Sendable {
    case info, meets, meet(String), event(String, Int), entry(String, Int, Int), calendar
    case searchAthletes(String), diverIndex, latest([String]), athlete(String), personalBests(String), clubs, club(String)
    case place(String, String, Int, Int)
    /// `nil`: the newest season.
    case rankings(season: String?)
    case compare(String, String)
    case dive(String, athletes: [String])
    /// The two routes that write, both POSTs: `APIClient.requestHide` and `requestSignInRemoval`.
    case hideRequest(String)
    case signInRemoval

    var path: String {
        switch self {
        case .info: "api/v1/info"
        case .meets: "api/v1/meets"
        case .meet(let slug): "api/v1/meets/\(slug)"
        case .event(let slug, let ordinal): "api/v1/meets/\(slug)/events/\(ordinal)"
        case .entry(let slug, let event, let entry): "api/v1/meets/\(slug)/events/\(event)/entries/\(entry)"
        case .calendar: "api/v1/calendar"
        case .rankings: "api/v1/rankings"
        case .searchAthletes: "api/v1/athletes"
        case .diverIndex: "api/v1/athletes/index"
        case .latest: "api/v1/athletes/latest"
        case .athlete(let id): "api/v1/athletes/\(id)"
        case .personalBests(let id): "api/v1/athletes/\(id)/personal-bests"
        case .hideRequest(let id): "api/v1/athletes/\(id)/hide-request"
        case .signInRemoval: "api/v1/sign-in-removal"
        case .place(let id, let slug, let event, let entry): "api/v1/athletes/\(id)/places/\(slug)/\(event)/\(entry)"
        case .compare(let id, let other): "api/v1/athletes/\(id)/compare/\(other)"
        case .clubs: "api/v1/clubs"
        case .club(let id): "api/v1/clubs/\(id)"
        // A synchro pair's "401C/201B" is one segment; `fetch` keeps its escape.
        case .dive(let code, _): "api/v1/dives/\(code.replacingOccurrences(of: "/", with: "%2F"))"
        }
    }

    var queryItems: [URLQueryItem] {
        switch self {
        case .searchAthletes(let query):
            [URLQueryItem(name: "q", value: query.trimmingCharacters(in: .whitespacesAndNewlines))]
        case .latest(let ids):
            [URLQueryItem(name: "ids", value: ids.joined(separator: ","))]
        case .rankings(let season?):
            [URLQueryItem(name: "season", value: season)]
        case .dive(_, let athletes):
            athletes.map { URLQueryItem(name: "athlete", value: $0) }
        default:
            []
        }
    }

    var timeout: TimeInterval {
        self == .info ? 8 : 15
    }

    /// The offline-store key: the path and the percent-encoded query, independent of the host.
    var key: String {
        var components = URLComponents()
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let query = components.percentEncodedQuery else { return path }
        return "\(path)?\(query)"
    }
}

/// What came of a request to DiveTen. It does nothing by itself: a person reads it.
public enum RequestAnswer: String, Sendable, Decodable {
    /// Stored: it waits for a person.
    case received
    /// This person had already asked.
    case already
    /// The server cannot take requests yet (`405`): nothing was sent.
    case unavailable
}

public struct SavedCopy: Sendable, Equatable {
    public let savedAt: Date
    public let error: APIError
}

/// A reply and, when it is a saved copy, when it was saved and why the network failed.
public struct Loaded<Value: Sendable>: Sendable {
    public let value: Value
    /// `nil`: fresh from the network.
    public let saved: SavedCopy?
}

public struct APIClient: Sendable {
    public let baseURL: URL
    public let token: String?
    let transport: any HTTPTransport
    let store: OfflineStore?
    let diverIndex: DiverIndexStore?

    public init(
        baseURL: URL, token: String?, transport: any HTTPTransport = URLSessionTransport(),
        store: OfflineStore? = nil, diverIndex: DiverIndexStore? = nil
    ) {
        self.baseURL = baseURL
        self.token = token
        self.transport = transport
        self.store = store
        self.diverIndex = diverIndex
    }

    public func info() async throws -> Info {
        struct VersionProbe: Decodable { let apiVersion: Int }
        let data = try await fetch(.info)
        let probe = try decode(VersionProbe.self, data, route: .info)
        if probe.apiVersion != 1 { throw APIError.incompatible(probe.apiVersion) }
        return try decode(Info.self, data, route: .info)
    }

    public func meets() async throws -> Loaded<MeetsReply> {
        try await load(.meets)
    }

    public func meet(slug: String) async throws -> Loaded<MeetReply> {
        try await load(.meet(slug))
    }

    public func event(meet: String, ordinal: Int) async throws -> Loaded<EventReply> {
        try await load(.event(meet, ordinal))
    }

    public func entry(meet: String, event: Int, entry: Int) async throws -> Loaded<EntryReply> {
        try await load(.entry(meet, event, entry))
    }

    public func calendar() async throws -> Loaded<CalendarReply> {
        try await load(.calendar)
    }

    public func rankings(season: String?) async throws -> Loaded<RankingsReply> {
        try await load(.rankings(season: season))
    }

    /// The server's search. Its replies are not kept: offline, or with the server out of reach, the
    /// answer comes from the saved diver list (`OfflineSearch.list`), or says none is saved
    /// (`OfflineSearch.noList`); a client with no diver list store throws as for any route.
    public func searchAthletes(_ query: String) async throws -> Loaded<AthleteSearchAnswer> {
        let empty = AthleteSearchReply(athletes: [], hasMore: false)
        guard AthleteSearch.canSearch(query) else {
            return Loaded(value: AthleteSearchAnswer(reply: empty, offline: nil), saved: nil)
        }
        let route = Route.searchAthletes(query)
        do {
            let data = try await fetch(route)
            let reply = try decode(AthleteSearchReply.self, data, route: route)
            return Loaded(value: AthleteSearchAnswer(reply: reply, offline: nil), saved: nil)
        } catch let error as APIError where error == .offline || error == .unreachable {
            guard let diverIndex else { throw error }
            guard let saved = diverIndex.load() else {
                return Loaded(value: AthleteSearchAnswer(reply: empty, offline: .noList), saved: nil)
            }
            let reply = saved.index.search(query)
            return Loaded(value: AthleteSearchAnswer(reply: reply, offline: .list(generatedAt: saved.generatedAt)), saved: nil)
        }
    }

    /// Downloads the diver list and saves it when the saved one needs it
    /// (`DiverIndexStore.needsRefresh`). Any failure (no network, a 401, a server error, a reply that
    /// does not decode or whose `generatedAt` does not parse) keeps the saved list and throws
    /// nothing, so it never opens sign-in. A cancelled task saves nothing.
    public func refreshDiverIndex() async {
        guard let diverIndex, diverIndex.needsRefresh(),
            let data = try? await fetch(.diverIndex),
            let index = try? decode(DiverIndex.self, data, route: .diverIndex),
            DiverIndex.date(index.generatedAt) != nil,
            !Task.isCancelled
        else { return }
        try? diverIndex.save(data)
    }

    public func latestResults(for ids: [String]) async throws -> Loaded<LatestResultsReply> {
        guard !ids.isEmpty else {
            return Loaded(value: LatestResultsReply(results: [], merged: [:]), saved: nil)
        }
        return try await load(.latest(Array(ids.prefix(FollowList.limit))))
    }

    public func athlete(id: String) async throws -> Loaded<AthleteReply> {
        try await load(.athlete(id))
    }

    public func personalBests(id: String) async throws -> Loaded<PersonalBestsReply> {
        try await load(.personalBests(id))
    }

    public func place(id: String, meet: String, event: Int, entry: Int) async throws -> Loaded<PlaceReply> {
        try await load(.place(id, meet, event, entry))
    }

    public func compare(id: String, with other: String) async throws -> Loaded<CompareReply> {
        try await load(.compare(id, other))
    }

    /// What a dive code means, the DDs printed for it, and each diver's record on it.
    public func dive(code: String, athletes: [String]) async throws -> Loaded<DiveReply> {
        try await load(.dive(code, athletes: athletes))
    }

    public func clubs() async throws -> Loaded<ClubsReply> {
        try await load(.clubs)
    }

    public func club(id: String) async throws -> Loaded<ClubReply> {
        try await load(.club(id))
    }

    /// Asks DiveTen to hide a diver's profile. Never kept on the device; offline or out of reach it
    /// throws, as any call.
    public func requestHide(athlete id: String) async throws -> RequestAnswer {
        try await post(.hideRequest(id))
    }

    /// Asks DiveTen to delete this person's own sign-in.
    public func requestSignInRemoval() async throws -> RequestAnswer {
        try await post(.signInRemoval)
    }

    private func post(_ route: Route) async throws -> RequestAnswer {
        struct Reply: Decodable { let status: RequestAnswer }
        do {
            let data = try await fetch(route, posting: Data("{}".utf8))
            return try decode(Reply.self, data, route: route).status
        } catch APIError.server(405) {
            // A server from before this route refuses any POST behind Access.
            return .unavailable
        }
    }

    // MARK: - Requests

    private func load<Value: Decodable & Sendable>(_ route: Route) async throws -> Loaded<Value> {
        do {
            let data = try await fetch(route)
            let value = try decode(Value.self, data, route: route)
            try? store?.save(data, for: route.key)
            return Loaded(value: value, saved: nil)
        } catch let error as APIError {
            switch error {
            case .offline, .unreachable:
                if let saved = store?.load(for: route.key),
                    let value = try? DiveTenJSON.decoder.decode(Value.self, from: saved.data)
                {
                    return Loaded(value: value, saved: SavedCopy(savedAt: saved.savedAt, error: error))
                }
            case .notFound:
                store?.remove(for: route.key)
            default:
                break
            }
            throw error
        }
    }

    private func fetch(_ route: Route, posting body: Data? = nil) async throws -> Data {
        guard let token else { throw APIError.signInNeeded }
        var components = URLComponents(url: baseURL.appending(path: route.path), resolvingAgainstBaseURL: false)
        components?.queryItems = route.queryItems.isEmpty ? nil : route.queryItems
        // `appending(path:)` escapes a path's "%" again.
        if let escaped = components?.percentEncodedPath {
            components?.percentEncodedPath = escaped.replacingOccurrences(of: "%252F", with: "%2F")
        }
        guard let url = components?.url else { throw APIError.unreachable }
        var request = URLRequest(url: url, timeoutInterval: route.timeout)
        request.setValue(token, forHTTPHeaderField: AccessToken.header)
        request.setValue("application/json", forHTTPHeaderField: "accept")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "content-type")
        }

        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await transport.send(request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch let error as URLError {
            throw APIError(error)
        }

        if let host = response.url?.host(), host.hasSuffix("cloudflareaccess.com") {
            throw APIError.signInNeeded
        }
        switch response.statusCode {
        case 200..<300:
            return data
        case 300..<400:
            throw Self.isAccessLogin(response.value(forHTTPHeaderField: "Location"))
                ? APIError.signInNeeded : APIError.server(response.statusCode)
        case 401, 403:
            throw APIError.signInNeeded
        case 404:
            throw route == .info ? APIError.server(404) : APIError.notFound
        default:
            throw APIError.server(response.statusCode)
        }
    }

    private static func isAccessLogin(_ location: String?) -> Bool {
        guard let location, let url = URL(string: location) else { return false }
        if let host = url.host()?.lowercased(), host.hasSuffix(".cloudflareaccess.com") { return true }
        return url.path(percentEncoded: false).contains("/cdn-cgi/access/")
    }

    private func decode<T: Decodable>(_: T.Type, _ data: Data, route: Route) throws -> T {
        do {
            return try DiveTenJSON.decoder.decode(T.self, from: data)
        } catch {
            throw APIError.decoding("\(route.path): \(error)")
        }
    }
}
