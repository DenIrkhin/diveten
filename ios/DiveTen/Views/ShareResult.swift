import CoreTransferable
import DiveTenKit
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// One result as a picture for the system's share sheet: the name, the event, the total, the final
/// rank and the meet, as the results pages show them. The picture is drawn on the device, only when
/// the share sheet asks for it.
nonisolated struct ResultPicture: Transferable, Sendable {
    let t: AppText
    let event: EventDetail
    let entry: EntryItem
    let meet: MeetDetail

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { picture in
            try await picture.png()
        }
        .suggestedFileName("DiveTen.png")
    }

    /// The card at three pixels a point, 1080 pixels wide. It takes no setting from the screen, so
    /// it looks the same whatever the device's appearance and text size.
    @MainActor private func png() throws -> Data {
        let renderer = ImageRenderer(content: ResultCardView(picture: self))
        renderer.scale = 3
        guard let data = renderer.uiImage?.pngData() else { throw CocoaError(.fileWriteUnknown) }
        return data
    }

    /// The team's name for a team event, else the divers'.
    var name: String {
        event.apparatus == "team" ? (entry.club ?? divers) : divers
    }

    var divers: String {
        entry.divers.map(\.name).joined(separator: " / ")
    }

    /// The rank with its tags spelled out, since the picture has no legend.
    var rankLine: String {
        if entry.status == .exhibition { return t(.exhibitionTitle) }
        let line = t(.finalRank, ["rank": entry.rank.map(String.init) ?? "-"])
        return entry.status == .visitor ? "\(line) · \(t(.visitorTitle))" : line
    }
}

/// "Partager le résultat": the share sheet with the result's picture.
struct ShareResultLink: View {
    let picture: ResultPicture

    var body: some View {
        ShareLink(
            item: picture,
            preview: SharePreview(Text(verbatim: "\(picture.name), \(picture.meet.name)"), image: picture)
        ) {
            Label(picture.t(.shareResult), systemImage: "square.and.arrow.up")
        }
        .accessibilityIdentifier("result.share")
    }
}

extension View {
    /// Loads the meet of `slug` for the pictures of its results: an entry's and a ranking's replies
    /// do not name it. Until it answers, and when it cannot, there is nothing to share.
    func loadsMeet(_ slug: String, into meet: Binding<MeetDetail?>) -> some View {
        modifier(MeetLoader(slug: slug, meet: meet))
    }
}

private struct MeetLoader: ViewModifier {
    @Environment(AppModel.self) private var model
    let slug: String
    @Binding var meet: MeetDetail?

    func body(content: Content) -> some View {
        content.task(id: slug) {
            let fetch = await model.fetch { [slug] in try await $0.meet(slug: slug) }
            if case .loaded(let reply, _)? = fetch { meet = reply.meet }
        }
    }
}

/// The picture's content, on the header's gradient.
private struct ResultCardView: View {
    let picture: ResultPicture

    var body: some View {
        let t = picture.t
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(picture.name)
                    .font(Theme.TypeScale.screenTitle)
                if picture.event.apparatus == "team", picture.entry.club != nil {
                    Text(picture.divers)
                        .font(Theme.TypeScale.meta)
                }
                Text(t.event(picture.event))
                    .font(Theme.TypeScale.meta)
                    .foregroundStyle(Theme.Palette.onHeroSecondary)
            }
            VStack(alignment: .leading, spacing: Theme.Space.xs) {
                Text(verbatim: "\(t(.scorePoints)) \(t.points(picture.entry.total))")
                    .font(.system(.largeTitle, design: .rounded, weight: .bold).monospacedDigit())
                Text(picture.rankLine)
                    .font(Theme.TypeScale.rowTitle)
            }
            VStack(alignment: .leading, spacing: Theme.Space.xxs) {
                Text(picture.meet.name)
                    .font(Theme.TypeScale.rowTitle)
                if let dates = DateText.range(picture.meet.startDate, picture.meet.endDate, lang: t.lang) {
                    Text(dates)
                        .font(Theme.TypeScale.meta)
                }
                Text(verbatim: "DiveTen · \(AppModel.siteHost)")
                    .font(Theme.TypeScale.note)
                    .foregroundStyle(Theme.Palette.onHeroSecondary)
                    .padding(.top, Theme.Space.m)
            }
        }
        .foregroundStyle(Theme.Palette.onHero)
        .fixedSize(horizontal: false, vertical: true)
        .padding(Theme.Space.l + Theme.Space.s)
        .frame(width: 360, alignment: .leading)
        .background(Theme.Palette.hero)
    }
}
