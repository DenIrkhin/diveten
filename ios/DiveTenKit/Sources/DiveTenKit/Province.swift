/// A province whose results DiveTen can show (`src/domain/province.ts`). Quebec is the default: a
/// request for it sends no `province` parameter. The server names the provinces an account may pick
/// (`Info.provinces`).
public enum Province: String, CaseIterable, Sendable {
    case qc = "QC", on = "ON", bc = "BC", ab = "AB", sk = "SK", mb = "MB", nl = "NL"

    /// The provinces to offer for an `Info.provinces` list, in its order; a code this build does not
    /// know is left out. Quebec alone when the list is missing or names none.
    public static func offered(_ codes: [String]?) -> [Province] {
        let known = (codes ?? []).compactMap(Province.init(rawValue:))
        return known.isEmpty ? [.qc] : known
    }

    /// The last chosen province while it is offered, else Quebec.
    public static func shown(_ choice: Province, among offered: [Province]) -> Province {
        offered.contains(choice) ? choice : .qc
    }

    /// The province as the empty meets list names it: "Ontario" in English, "en Ontario" in French.
    public func placeName(lang: Lang) -> String {
        guard lang == .fr else { return name(lang: lang) }
        return switch self {
        case .qc: "au Québec"
        case .mb: "au Manitoba"
        case .nl: "à Terre-Neuve-et-Labrador"
        case .on, .bc, .ab, .sk: "en \(name(lang: lang))"
        }
    }

    public func name(lang: Lang) -> String {
        switch self {
        case .qc: lang == .fr ? "Québec" : "Quebec"
        case .on: "Ontario"
        case .bc: lang == .fr ? "Colombie-Britannique" : "British Columbia"
        case .ab: "Alberta"
        case .sk: "Saskatchewan"
        case .mb: "Manitoba"
        case .nl: lang == .fr ? "Terre-Neuve-et-Labrador" : "Newfoundland and Labrador"
        }
    }
}
