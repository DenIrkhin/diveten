import DiveTenKit
import SwiftUI

/// What a dive code means (`renderDivePage`, `worker/app/render.ts`): its group, take-off
/// direction, somersaults, twists and position; then each diver's record on it and the DDs booklets
/// print for it from each board.
struct DiveView: View {
    let t: AppText
    let code: String
    let athletes: [String]

    var body: some View {
        RemoteContent(
            t: t, key: "\(code)/\(athletes.joined(separator: ","))",
            load: { [code, athletes] client in
                try await client.dive(code: code, athletes: athletes)
            }
        ) { reply in
            DiveDetails(t: t, reply: reply)
        }
        .navigationTitle(code)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DiveDetails: View {
    let t: AppText
    let reply: DiveReply

    var body: some View {
        List {
            ForEach(reply.parts, id: \.code) { part in
                Section {
                    VStack(alignment: .leading, spacing: Theme.Space.xs) {
                        Text(verbatim: part.code)
                            .font(Theme.TypeScale.screenTitle)
                        if let name = DiveNames.name(part.code, lang: t.lang) {
                            Text(verbatim: name)
                                .font(Theme.TypeScale.meta)
                        }
                    }
                    .padding(.vertical, Theme.Space.s)
                    .accessibilityElement(children: .combine)
                    .heroRow()
                    if let decoded = part.decoded {
                        facts(decoded, letter: part.code.last)
                            .surfaceRow()
                    }
                }
            }
            ForEach(reply.athletes, id: \.id) { athlete in
                Section {
                    NavigationLink(value: Destination.athlete(id: athlete.id)) {
                        Label(athlete.name, systemImage: "person")
                    }
                    if let best = athlete.best, let average = athlete.average {
                        if athlete.heights.count > 1 {
                            ForEach(Array(athlete.heights.enumerated()), id: \.offset) { _, row in
                                record(board(row.height), count: row.count, best: row.best, average: row.average)
                            }
                            record(t(.diveAllBoards), count: athlete.count, best: best, average: average)
                        } else {
                            record(
                                board(athlete.heights.first?.height), count: athlete.count, best: best,
                                average: average)
                        }
                    } else {
                        Text(t(.diveNeverDone))
                            .font(Theme.TypeScale.note)
                            .foregroundStyle(Theme.Palette.textSecondary)
                    }
                } footer: {
                    if athlete.id == reply.athletes.last?.id {
                        Text(t(.diveRecordNote))
                    }
                }
                .surfaceRow()
            }
            if !reply.dd.isEmpty {
                Section {
                    ForEach(reply.dd, id: \.height) { row in
                        LabeledContent(board(row.height)) {
                            Text(
                                verbatim: row.values
                                    .map { "\(String(format: "%.1f", $0.dd)) (\($0.count))" }
                                    .joined(separator: " · "))
                                .monospacedDigit()
                                .multilineTextAlignment(.trailing)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text(t(.diveDdByBoard))
                } footer: {
                    Text(t(.diveDdNote))
                }
                .surfaceRow()
            }
        }
        .themedList()
        .accessibilityIdentifier("dive.list")
    }

    /// The group, take-off direction, somersaults, twists and position, one per row.
    @ViewBuilder private func facts(_ decoded: DecodedDive, letter: Character?) -> some View {
        if let group = word(decoded.group) {
            fact(.diveGroup, decoded.flying ? "\(group), \(t(.diveFlying))" : group)
        }
        if let direction = decoded.direction, let name = word(direction) {
            fact(.diveDirection, name)
        }
        fact(.diveSomersaults, DiveNames.halves(decoded.somersaults))
        fact(.diveTwists, DiveNames.halves(decoded.twists))
        if let letter, let position = DiveNames.position(letter, lang: t.lang) {
            fact(.divePosition, position)
        }
    }

    private func fact(_ term: Word, _ value: String) -> some View {
        LabeledContent(t(term), value: value)
            .accessibilityElement(children: .combine)
    }

    /// A group or direction in the app's language; nil for a value this build does not know.
    private func word(_ group: DiveGroup) -> String? {
        switch group {
        case .forward: t(.diveForward)
        case .back: t(.diveBack)
        case .reverse: t(.diveReverse)
        case .inward: t(.diveInward)
        case .twisting: t(.diveTwisting)
        case .armstand: t(.diveArmstand)
        case .unknown: nil
        }
    }

    private func board(_ height: String?) -> String {
        height.map(DiveNames.board) ?? "-"
    }

    private func record(_ label: String, count: Int, best: Double, average: Double) -> some View {
        VStack(alignment: .leading, spacing: Theme.Space.xxs) {
            Text(verbatim: label)
                .font(Theme.TypeScale.rowTitle)
            Group {
                Text(t(.diveTimes, ["count": "\(count)"]))
                Text(t(.diveBest, ["points": t.points(best)]))
                Text(t(.diveAverage, ["points": t.points(average)]))
            }
            .font(Theme.TypeScale.meta)
            .monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}
