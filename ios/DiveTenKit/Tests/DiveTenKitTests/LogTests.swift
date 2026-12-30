import Foundation
import Testing

@testable import DiveTenKit

/// What the log writes for a request and a decode failure carries no value of either.
@Suite struct LogTests {
    @Test func routeTemplatesHoldNoValue() {
        let value = "secret"
        let routes: [Route] = [
            .info, .meets, .meet(value), .event(value, 7), .entry(value, 7, 7), .calendar, .searchAthletes(value),
            .diverIndex, .latest([value]), .athlete(value), .personalBests(value), .clubs, .club(value),
            .place(value, value, 7, 7), .rankings(season: value), .compare(value, value),
            .dive(value, athletes: [value]),
        ]
        for route in routes {
            #expect(!route.template.contains(value))
            #expect(!route.template.contains("7"))
            #expect(route.template.split(separator: "/").count == route.path.split(separator: "/").count)
        }
    }

    @Test func decodeSummaryNamesFieldsButNoValueOrDictionaryKey() {
        struct Reply: Decodable {
            struct Item: Decodable { let total: Double }
            let items: [Item]
            let merged: [String: String]
        }
        func summary(_ json: String) -> String {
            do {
                _ = try JSONDecoder().decode(Reply.self, from: Data(json.utf8))
                return ""
            } catch {
                return Log.summary(of: error)
            }
        }
        #expect(summary(#"{"items":[{"total":"secret"}],"merged":{}}"#) == "typeMismatch Double at items.[0].total")
        #expect(summary(#"{"items":[{}],"merged":{}}"#) == "keyNotFound at items.[0].total")
        #expect(summary(#"{"items":[],"merged":{"secret-id":5}}"#) == "typeMismatch String at merged.*")
        #expect(summary(#"{"items":[],"merged":{"42":5}}"#) == "typeMismatch String at merged.*")
        #expect(summary("secret") == "dataCorrupted at (root)")
    }
}
