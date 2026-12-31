import AppIntents
import DiveTenKit
import WidgetKit

/// "Modifier le widget": the diver the widget shows.
struct SelectDiverIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "widget.name"
    static let description = IntentDescription("widget.description")

    @Parameter(title: "widget.diver") var diver: DiverEntity?
}

struct DiverEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "widget.diver"
    static let defaultQuery = DiverQuery()

    /// The diver's id and name, "<id>|<name>": the saved choice then shows again with no request.
    let id: String
    let club: String?

    init(id: String) {
        self.id = id
        club = nil
    }

    init(diverID: String, name: String, club: String?) {
        id = "\(diverID)|\(name)"
        self.club = club
    }

    var diverID: String { String(id.prefix { $0 != "|" }) }

    var displayRepresentation: DisplayRepresentation {
        let name = String(id.drop { $0 != "|" }.dropFirst())
        return DisplayRepresentation(title: "\(name)", subtitle: club.map { LocalizedStringResource("\($0)") })
    }
}

/// The picker: the followed divers, and the website's name search (2 letters or more).
struct DiverQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [DiverEntity] {
        identifiers.map(DiverEntity.init(id:))
    }

    func entities(matching string: String) async throws -> [DiverEntity] {
        let province = Keychain.readWidgetSettings().province.flatMap(Province.init(rawValue:)) ?? .qc
        return try await WidgetAPI.client(province: province).searchAthletes(string).value.reply.athletes.map {
            DiverEntity(diverID: $0.id, name: $0.name, club: $0.club)
        }
    }

    func suggestedEntities() async throws -> [DiverEntity] {
        try await WidgetAPI.client().latestResults(for: Keychain.readWidgetSettings().follows).value.results.map {
            DiverEntity(diverID: $0.athlete.id, name: $0.athlete.name, club: $0.result.entry.club)
        }
    }
}
