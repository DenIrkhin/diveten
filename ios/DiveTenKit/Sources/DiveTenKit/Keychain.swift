import Foundation
import Security

/// What the home-screen widget takes from the app: the followed divers, newest first, the app's
/// language choice (`system`, `fr` or `en`), the province its name search looks in and whether the
/// site is open without a sign-in.
public struct WidgetSettings: Codable, Equatable, Sendable {
    public var follows: [String]
    public var language: String
    /// A `Province` code; `nil` for Quebec, and in settings an earlier version saved.
    public var province: String?
    /// `true` while the widget may ask without a token.
    public var open: Bool?

    public init(follows: [String] = [], language: String = "system", province: String? = nil, open: Bool? = nil) {
        self.follows = follows
        self.language = language
        self.province = province
        self.open = open
    }
}

/// What DiveTen keeps in the Keychain: the Access token and the widget's settings, readable after the
/// first unlock, on this device only. The app writes them in its own access group (its application
/// identifier). The widget extension lists that group in `Config/DiveTenWidget.entitlements` and only
/// reads, so the two share no app group.
public enum Keychain {
    private static let tokenService = "diveten.access-token"
    private static let widgetService = "diveten.widget"

    public static func readToken() -> String? {
        read(tokenService).flatMap { String(data: $0, encoding: .utf8) }
    }

    public static func save(token: String) {
        save(Data(token.utf8), service: tokenService)
    }

    #if DEBUG
    /// The widget's UI test: the app saves this and a fixtures folder's path as the token, and the
    /// widget then reads that folder instead of the website.
    public static let widgetFixturesPrefix = "widget-fixtures:"
    #endif

    public static func deleteToken() {
        delete(tokenService)
    }

    public static func readWidgetSettings() -> WidgetSettings {
        read(widgetService).flatMap { try? JSONDecoder().decode(WidgetSettings.self, from: $0) } ?? WidgetSettings()
    }

    public static func save(_ settings: WidgetSettings) {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        save(data, service: widgetService)
    }

    private static func query(_ service: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
    }

    private static func read(_ service: String) -> Data? {
        var query = query(service)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func save(_ data: Data, service: String) {
        delete(service)
        var query = query(service)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    private static func delete(_ service: String) {
        SecItemDelete(query(service) as CFDictionary)
    }
}
