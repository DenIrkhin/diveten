import Foundation

/// Plain names of dive codes such as `103B`, in French and English: "Avant 1½ saut périlleux, carpé",
/// "Forward 1½ somersaults, pike". They come from `dive-names.json`: every dive number of World
/// Aquatics' tables of degrees of difficulty, with the positions those tables list (the file's
/// `source` and `date`). The web reads the same file (`worker/dive-names.ts`).
public enum DiveNames {
    /// The dive's name, a comma, then its position; nil for a code the table lacks, such as a
    /// handstand `100A`, a high dive, or a synchro pair's `401C/201B`.
    public static func name(_ code: String, lang: Lang) -> String? {
        guard let table, let letter = code.last,
            let number = table.dives[String(code.dropLast())], number.positions.contains(letter),
            let position = table.positions[String(letter)]
        else { return nil }
        return "\(number.word(lang)), \(position.word(lang))"
    }

    struct Position: Decodable, Sendable {
        let en: String
        let fr: String
        func word(_ lang: Lang) -> String { lang == .fr ? fr : en }
    }

    struct DiveNumber: Decodable, Sendable {
        let en: String
        let fr: String
        let positions: String
        func word(_ lang: Lang) -> String { lang == .fr ? fr : en }
    }

    struct Table: Decodable, Sendable {
        let positions: [String: Position]
        let dives: [String: DiveNumber]
    }

    /// The bundled table, read once; nil only when the file is missing or broken, which
    /// `DiveNamesTests` rules out.
    static let table: Table? = Bundle.module.url(forResource: "dive-names", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }
        .flatMap { try? JSONDecoder().decode(Table.self, from: $0) }
}
