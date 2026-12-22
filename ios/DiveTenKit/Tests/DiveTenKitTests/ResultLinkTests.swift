import Foundation
import Testing

@testable import DiveTenKit

private func result(hasDives: Bool) throws -> AthleteResult {
    let json = """
        {"meet":{"slug":"coupe-2026","name":"Coupe","startDate":null,"endDate":null},
         "event":{"ordinal":2,"title":"Girls 1 m","sex":"F","ageGroup":"13-14","apparatus":"1m","round":"final"},
         "entry":{"ordinal":0,"rank":1,"total":183.45,"status":"ranked","club":null,"clubId":null,"hasDives":\(hasDives)}}
        """
    return try DiveTenJSON.decoder.decode(AthleteResult.self, from: Data(json.utf8))
}

@Suite struct ResultLinkTests {
    @Test func aTapOpensTheDivesAsTheWebsiteAddressesThem() throws {
        let link = ResultLink(try result(hasDives: true))
        #expect(link.url.absoluteString == "https://diveten.com/meets/coupe-2026/2/0")
        #expect(ResultLink(link.url) == .entry(slug: "coupe-2026", event: 2, entry: 0))
    }

    @Test func aResultOnlyInTheFinalStandingsOpensItsEvent() throws {
        let link = ResultLink(try result(hasDives: false))
        #expect(ResultLink(link.url) == .event(slug: "coupe-2026", event: 2))
    }

    @Test(arguments: [
        "https://diveten.com/api/v1/app-sign-in/callback#code=x&state=y",
        "https://example.com/meets/coupe-2026/2/0",
        "http://diveten.com/meets/coupe-2026/2/0",
        "https://diveten.com/meets/coupe-2026",
        "https://diveten.com/meets/coupe-2026/two",
        "https://diveten.com/meets/coupe-2026/2/x",
        "https://diveten.com/meets/coupe-2026/2/0/1",
    ])
    func otherAddressesOpenNothing(address: String) throws {
        #expect(ResultLink(try #require(URL(string: address))) == nil)
    }
}
