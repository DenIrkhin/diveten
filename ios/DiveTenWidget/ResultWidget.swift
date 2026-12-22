import DiveTenKit
import SwiftUI
import WidgetKit

@main
struct DiveTenWidgets: WidgetBundle {
    var body: some Widget {
        ResultWidget()
    }
}

/// The home-screen widget with a diver's latest result; a tap opens it in the app.
struct ResultWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "latest-result", intent: SelectDiverIntent.self, provider: ResultProvider()) {
            entry in
            ResultWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("widget.name")
        .description("widget.description")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/// The result, or the sentence that says why there is none, in the app's language. With no result,
/// a tap opens the app.
struct ResultWidgetView: View {
    let entry: ResultTimelineEntry

    var body: some View {
        switch entry.content {
        case .result(let card):
            ResultCardView(card: card)
                .widgetURL(card.url)
        case .chooseDiver:
            message(
                "Maintenez le widget, puis « Modifier le widget », pour choisir un plongeur.",
                "Touch and hold, then Edit Widget, to choose a diver.")
        case .signIn:
            message("Ouvrez DiveTen pour vous connecter.", "Open DiveTen to sign in.")
        case .noResult:
            message("Aucun résultat", "No results")
        case .failed(let error):
            sentence(error.message(entry.lang))
        }
    }

    private func message(_ fr: String, _ en: String) -> some View {
        sentence(entry.lang == .fr ? fr : en)
    }

    private func sentence(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .minimumScaleFactor(0.8)
    }
}

/// Name, event, meet and date, then the rank and the points.
private struct ResultCardView: View {
    let card: ResultCard

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: card.name)
                .font(.headline)
                .lineLimit(2)
            Text(verbatim: card.event)
                .font(.caption)
                .lineLimit(2)
            Group {
                Text(verbatim: card.meet)
                Text(verbatim: card.date)
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            Spacer(minLength: 2)
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: card.rank)
                    .font(.caption.bold())
                    .lineLimit(2)
                Spacer(minLength: 4)
                Text(verbatim: card.points)
                    .font(.system(.title3, design: .rounded, weight: .bold).monospacedDigit())
                    .lineLimit(1)
            }
        }
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .combine)
    }
}
