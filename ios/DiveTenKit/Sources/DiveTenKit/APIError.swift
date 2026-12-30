import Foundation

public enum Lang: String, Sendable, CaseIterable {
    case fr, en

    /// The language of the app's choice: `fr`, `en`, or for any other value the device's (English when
    /// it prefers English, else French).
    public static func chosen(_ choice: String) -> Lang {
        Lang(rawValue: choice) ?? (Locale.preferredLanguages.first?.hasPrefix("en") == true ? .en : .fr)
    }
}

public enum APIError: Error, Equatable, Sendable {
    case offline, signInNeeded, unreachable, notFound, incompatible(Int), server(Int), decoding(String)

    /// The case's name, without its value, for the log.
    var kind: String {
        switch self {
        case .offline: "offline"
        case .signInNeeded: "signInNeeded"
        case .unreachable: "unreachable"
        case .notFound: "notFound"
        case .incompatible: "incompatible"
        case .server: "server"
        case .decoding: "decoding"
        }
    }

    /// A plain sentence for the screen. The `decoding` reason is for logs and is not shown.
    public func message(_ lang: Lang) -> String {
        switch (self, lang) {
        case (.offline, .fr): "Pas de connexion Internet."
        case (.offline, .en): "This device is offline."
        case (.signInNeeded, .fr): "Connectez-vous pour voir les résultats."
        case (.signInNeeded, .en): "Sign in to see results."
        case (.unreachable, .fr): "DiveTen ne répond pas. Réessayez dans un moment."
        case (.unreachable, .en): "DiveTen is not answering. Try again in a moment."
        case (.notFound, .fr): "Page introuvable."
        case (.notFound, .en): "Page not found."
        case (.incompatible(let n), .fr): "Le serveur utilise la version \(n) de l'API. Mettez l'app à jour."
        case (.incompatible(let n), .en): "The server uses API version \(n). Update the app."
        case (.server(let s), .fr): "Erreur du serveur (\(s)). Réessayez plus tard."
        case (.server(let s), .en): "Server error (\(s)). Try again later."
        case (.decoding, .fr): "Le serveur a envoyé une réponse que l'app ne sait pas lire."
        case (.decoding, .en): "The server sent a reply this app cannot read."
        }
    }

    /// `.cancelled` is handled by the client before this.
    public init(_ error: URLError) {
        switch error.code {
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
            self = .offline
        default:
            self = .unreachable
        }
    }
}
