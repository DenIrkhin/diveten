import DiveTenKit
import Foundation

/// Which language the app shows: the device's (English when it prefers English, else French),
/// French or English.
nonisolated enum LanguageChoice: String, CaseIterable, Sendable {
    case system, fr, en

    var lang: Lang {
        switch self {
        case .fr: .fr
        case .en: .en
        case .system: Locale.preferredLanguages.first?.hasPrefix("en") == true ? .en : .fr
        }
    }
}

/// The app's words. Tab and Settings words are the web app's (`worker/i18n.ts`, `APP_TEXT`).
nonisolated struct AppText: Sendable {
    let lang: Lang
    let meets: String
    let calendar: String
    let athletes: String
    let clubs: String
    let settings: String
    let loading: String
    let empty: String
    let calendarEmpty: String
    let searchLabel: String
    let searchHint: String
    let noAthletes: String
    let language: String
    let languageSystem: String
    let signedInAs: String
    let signOut: String
    let dataSources: String
    let privacy: String
    let privacyNotice: String
    let signInTitle: String
    let signInHint: String
    let signIn: String
    let cancel: String

    static func of(_ lang: Lang) -> AppText {
        lang == .en ? en : fr
    }

    static let fr = AppText(
        lang: .fr,
        meets: "Compétitions",
        calendar: "Calendrier",
        athletes: "Athlètes",
        clubs: "Clubs",
        settings: "Réglages",
        loading: "Chargement…",
        empty: "Rien à afficher pour l'instant.",
        calendarEmpty: "Le calendrier de la saison n'est pas encore chargé.",
        searchLabel: "Nom de l'athlète",
        searchHint: "Au moins 2 lettres.",
        noAthletes: "Aucun athlète trouvé.",
        language: "Langue",
        languageSystem: "Système",
        signedInAs: "Connecté en tant que",
        signOut: "Se déconnecter",
        dataSources: "Sources des données",
        privacy: "Confidentialité",
        privacyNotice: "Pour masquer un profil, demandez à la personne qui vous a invité.",
        signInTitle: "Connexion",
        signInHint: "Entrez votre courriel : Cloudflare Access vous envoie un code de connexion.",
        signIn: "Se connecter",
        cancel: "Annuler")

    static let en = AppText(
        lang: .en,
        meets: "Meets",
        calendar: "Calendar",
        athletes: "Athletes",
        clubs: "Clubs",
        settings: "Settings",
        loading: "Loading…",
        empty: "Nothing to show yet.",
        calendarEmpty: "The season calendar is not loaded yet.",
        searchLabel: "Athlete name",
        searchHint: "At least 2 letters.",
        noAthletes: "No athlete found.",
        language: "Language",
        languageSystem: "System",
        signedInAs: "Signed in as",
        signOut: "Sign out",
        dataSources: "Data sources",
        privacy: "Privacy",
        privacyNotice: "To hide a profile, ask the person who invited you.",
        signInTitle: "Sign in",
        signInHint: "Enter your email: Cloudflare Access sends you a login code.",
        signIn: "Sign in",
        cancel: "Cancel")

    /// The pages the nightly ingest reads (`src/ingest/source-pages.ts`, `DEFAULT_SOURCE_PAGES`).
    static let sourcePages = [
        "https://www.plongeon.qc.ca/competitions-resultats",
        "https://diving.ca/international-and-national-event-results/",
        "https://diving.ca/provincial-and-local-events/",
    ]
}
