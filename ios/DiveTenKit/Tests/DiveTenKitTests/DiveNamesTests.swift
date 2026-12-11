import Testing

@testable import DiveTenKit

/// The names come from the bundled table: one code of each kind across the six groups, in both
/// languages, and codes the table lacks.
@Suite struct DiveNamesTests {
    static let samples: [(code: String, en: String, fr: String)] = [
        ("101A", "Forward dive, straight", "Plongeon avant, droit"),
        ("103B", "Forward 1½ somersaults, pike", "Avant 1½ saut périlleux, carpé"),
        ("113C", "Forward flying 1½ somersaults, tuck", "Avant 1½ saut périlleux pris au vol, groupé"),
        ("1011C", "Forward 5½ somersaults, tuck", "Avant 5½ sauts périlleux, groupé"),
        ("201C", "Back dive, tuck", "Plongeon arrière, groupé"),
        ("205B", "Back 2½ somersaults, pike", "Arrière 2½ sauts périlleux, carpé"),
        ("305C", "Reverse 2½ somersaults, tuck", "Renversé 2½ sauts périlleux, groupé"),
        ("402A", "Inward 1 somersault, straight", "Retourné 1 saut périlleux, droit"),
        ("5132D", "Forward 1½ somersaults 1 twist, free", "Avant 1½ saut périlleux avec 1 vrille, libre"),
        ("5211A", "Back dive ½ twist, straight", "Plongeon arrière avec ½ vrille, droit"),
        ("5253B", "Back 2½ somersaults 1½ twists, pike", "Arrière 2½ sauts périlleux avec 1½ vrille, carpé"),
        ("5337D", "Reverse 1½ somersaults 3½ twists, free", "Renversé 1½ saut périlleux avec 3½ vrilles, libre"),
        ("5412B", "Inward dive 1 twist, pike", "Plongeon retourné avec 1 vrille, carpé"),
        ("610A", "Armstand dive, back to the water, straight", "Plongeon en équilibre, dos à l’eau, droit"),
        ("612B", "Armstand forward 1 somersault, pike", "Équilibre avant 1 saut périlleux, carpé"),
        ("626C", "Armstand back 3 somersaults, tuck", "Équilibre arrière 3 sauts périlleux, groupé"),
        ("633C", "Armstand reverse 1½ somersaults, tuck", "Équilibre renversé 1½ saut périlleux, groupé"),
        ("6243D", "Armstand back 2 somersaults 1½ twists, free", "Équilibre arrière 2 sauts périlleux avec 1½ vrille, libre"),
    ]

    @Test func namesInBothLanguages() {
        for sample in Self.samples {
            #expect(DiveNames.name(sample.code, lang: .en) == sample.en, "\(sample.code)")
            #expect(DiveNames.name(sample.code, lang: .fr) == sample.fr, "\(sample.code)")
        }
    }

    @Test func codesTheTableLacksHaveNoName() {
        for code in ["H100A", "100A", "401C/201B", "5441B", "101D", "103E", "103b", "103", ""] {
            #expect(DiveNames.name(code, lang: .en) == nil, "\(code)")
            #expect(DiveNames.name(code, lang: .fr) == nil, "\(code)")
        }
    }

    @Test func theTableHoldsEveryNumber() throws {
        let table = try #require(DiveNames.table)
        #expect(table.dives.count == 142)
        #expect(table.positions.keys.sorted() == ["A", "B", "C", "D"])
    }
}
