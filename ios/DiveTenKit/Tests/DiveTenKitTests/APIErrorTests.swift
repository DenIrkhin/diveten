import Foundation
import Testing

@testable import DiveTenKit

@Suite struct APIErrorTests {
    @Test func offlineCodes() {
        for code in [URLError.Code.notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff] {
            #expect(APIError(URLError(code)) == .offline, "\(code)")
        }
    }

    @Test func unreachableCodes() {
        let codes: [URLError.Code] = [
            .timedOut, .cannotFindHost, .cannotConnectToHost, .networkConnectionLost, .secureConnectionFailed,
        ]
        for code in codes {
            #expect(APIError(URLError(code)) == .unreachable, "\(code)")
        }
    }

    private static let all: [APIError] = [
        .offline, .signInNeeded, .unreachable, .notFound, .incompatible(2), .server(503), .decoding("x"),
    ]

    @Test func everyMessageIsWrittenInBothLanguages() {
        for error in Self.all {
            let fr = error.message(.fr)
            let en = error.message(.en)
            #expect(!fr.isEmpty && !en.isEmpty, "\(error)")
            #expect(fr != en, "\(error)")
        }
    }

    @Test func quotedSentences() {
        #expect(APIError.offline.message(.fr) == "Pas de connexion Internet.")
        #expect(APIError.offline.message(.en) == "This device is offline.")
        #expect(APIError.signInNeeded.message(.fr) == "Connectez-vous pour voir les résultats.")
        #expect(APIError.signInNeeded.message(.en) == "Sign in to see results.")
        #expect(APIError.notFound.message(.fr) == "Page introuvable.")
        #expect(APIError.notFound.message(.en) == "Page not found.")
    }

    @Test func numbersShow() {
        for lang in Lang.allCases {
            #expect(APIError.incompatible(2).message(lang).contains("2"))
            #expect(APIError.server(503).message(lang).contains("503"))
        }
    }

    @Test func decodingReasonIsNotShown() {
        #expect(APIError.decoding("api/v1/meets: key missing").message(.en) == APIError.decoding("").message(.en))
    }
}
