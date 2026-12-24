import SwiftUI

/// DiveTen's design tokens. Colours are the asset catalog's colour sets, each with a light and a
/// dark variant (the brand is `AccentColor`); every text colour meets WCAG AA on the backgrounds it
/// is used on. Fonts are Dynamic Type text styles, so they follow the reader's text size; scores,
/// DD and points use monospaced digits. Computed properties keep every token free of Swift 6
/// global-state checks.
enum Theme {
    enum Palette {
        /// Deep pool blue: tint, links, filled buttons, dates, tags.
        static var brand: Color { .accentColor }
        /// Lane-rope teal: list section titles.
        static var accent: Color { Color(.dtAccent) }
        static var background: Color { Color(.dtBackground) }
        static var surface: Color { Color(.dtSurface) }
        static var surfaceRaised: Color { Color(.dtSurfaceRaised) }
        static var textPrimary: Color { Color(.dtTextPrimary) }
        static var textSecondary: Color { Color(.dtTextSecondary) }
        /// A judge's score that does not count; it is also struck through in a dashed outline.
        static var scoreDropped: Color { Color(.dtScoreDropped) }
        static var onHero: Color { Color(.dtOnHero) }
        static var onHeroSecondary: Color { Color(.dtOnHeroSecondary) }
        static var onMedal: Color { Color(.dtOnMedal) }
        /// A label on a filled brand button.
        static var onFill: Color { Color(.dtOnFill) }
        static var warning: Color { Color(.dtWarning) }
        static var warningSurface: Color { Color(.dtWarningSurface) }
        static var danger: Color { Color(.dtDanger) }

        /// A detail screen's header behind `onHero` text.
        static var hero: LinearGradient {
            LinearGradient(
                colors: [Color(.dtHeroTop), Color(.dtHeroBottom)], startPoint: .topLeading,
                endPoint: .bottomTrailing)
        }

        /// The medal of rank 1, 2 or 3: the badge's fill and its ring.
        static func medal(_ rank: Int) -> (fill: Color, ring: Color) {
            switch rank {
            case 1: (Color(.dtMedalGold), Color(.dtMedalGoldRing))
            case 2: (Color(.dtMedalSilver), Color(.dtMedalSilverRing))
            default: (Color(.dtMedalBronze), Color(.dtMedalBronzeRing))
            }
        }
    }

    /// The type scale, on Dynamic Type text styles.
    enum TypeScale {
        /// A detail screen's header: the meet, the diver, the team or the club.
        static var screenTitle: Font { .system(.title2, design: .rounded, weight: .bold) }
        /// The app's name on the welcome page.
        static var appTitle: Font { .system(.largeTitle, design: .rounded, weight: .bold) }
        static var rowTitle: Font { .headline }
        static var body: Font { .body }
        static var meta: Font { .subheadline }
        static var note: Font { .footnote }
        static var sectionTitle: Font { .footnote.weight(.semibold) }
        static var tag: Font { .caption.weight(.semibold) }
        static var badge: Font { .system(.subheadline, design: .rounded, weight: .bold).monospacedDigit() }
        static var score: Font { .system(.body, design: .rounded, weight: .medium).monospacedDigit() }
        static var points: Font { .system(.body, design: .rounded, weight: .semibold).monospacedDigit() }
        static var diveCode: Font { .headline.monospaced() }
    }

    enum Space {
        static var xxs: CGFloat { 2 }
        static var xs: CGFloat { 4 }
        static var s: CGFloat { 8 }
        static var m: CGFloat { 12 }
        static var l: CGFloat { 16 }
    }

    enum Radius {
        static var chip: CGFloat { 8 }
    }

    enum Width {
        /// The widest a list's content runs in a regular-width window (iPad), centred in it.
        static var readableList: CGFloat { 720 }
    }
}

extension View {
    /// A list or form on the app's background, its text in the primary colour. Its first section
    /// starts `Space.s` under the navigation bar, and sections sit `Space.l` apart, so content starts
    /// near the top of the screen. In a regular-width window (iPad) its content runs at most
    /// `Width.readableList` wide, centred; in a compact one (iPhone) it keeps the system's margins.
    func themedList() -> some View {
        scrollContentBackground(.hidden)
            .contentMargins(.top, Theme.Space.s, for: .scrollContent)
            .modifier(ReadableWidth())
            .listSectionSpacing(Theme.Space.l)
            .background(Theme.Palette.background)
            .foregroundStyle(Theme.Palette.textPrimary)
    }

    /// A row, or every row of a section, on the surface colour.
    func surfaceRow() -> some View {
        listRowBackground(Theme.Palette.surface)
    }

    /// A detail screen's header row: the hero gradient behind white text. VoiceOver reads the row, one
    /// element, as a heading, so the Headings rotor stops on it.
    func heroRow() -> some View {
        listRowBackground(Theme.Palette.hero)
            .foregroundStyle(Theme.Palette.onHero)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A list's width inside its safe area, and the safe area's leading and trailing insets (the iPad
/// sidebar is one at the leading edge).
private nonisolated struct ReadableFrame: Equatable, Sendable {
    var width: CGFloat = 0
    var leading: CGFloat = 0
    var trailing: CGFloat = 0
}

/// Centres a list's content in a column `Theme.Width.readableList` wide when the window is regular
/// width and wide enough; otherwise the list keeps the system's horizontal margins.
private struct ReadableWidth: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var frame = ReadableFrame()

    func body(content: Content) -> some View {
        content
            .contentMargins(.leading, margin(frame.leading), for: .scrollContent)
            .contentMargins(.trailing, margin(frame.trailing), for: .scrollContent)
            .onGeometryChange(for: ReadableFrame.self) { proxy in
                ReadableFrame(
                    width: proxy.size.width, leading: proxy.safeAreaInsets.leading,
                    trailing: proxy.safeAreaInsets.trailing)
            } action: { newFrame in
                frame = newFrame
            }
    }

    /// One side's margin, or `nil` for the system's: in a compact window, or when centring would
    /// leave `Theme.Space.l` or less on each side. The margin counts from the list's edge, so it
    /// adds that side's safe-area inset, which keeps the column clear of the sidebar.
    private func margin(_ inset: CGFloat) -> CGFloat? {
        guard sizeClass == .regular else { return nil }
        let side = (frame.width - Theme.Width.readableList) / 2
        return side > Theme.Space.l ? inset + side : nil
    }
}

/// A list section's title in the accent colour.
struct SectionTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .font(Theme.TypeScale.sectionTitle)
            .foregroundStyle(Theme.Palette.accent)
    }
}

/// A short label in a capsule: a club's code, a calendar meet's section, an event's entry count.
struct CapsuleTag: View {
    let text: String

    var body: some View {
        Text(text)
            .font(Theme.TypeScale.tag)
            .monospacedDigit()
            .foregroundStyle(Theme.Palette.brand)
            .padding(.horizontal, Theme.Space.s)
            .padding(.vertical, Theme.Space.xxs)
            .background(Theme.Palette.surfaceRaised, in: Capsule())
    }
}
