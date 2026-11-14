import Foundation

/// The web's `normalizeName` (`src/match/names.ts`): accents dropped, upper case, one space between words.
public func normalizeName(_ raw: String) -> String {
    var kept = String.UnicodeScalarView()
    for scalar in raw.decomposedStringWithCompatibilityMapping.unicodeScalars {
        switch scalar.properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: continue
        default: kept.append(scalar)
        }
    }
    return String(kept).uppercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
}
