import UIKit
import XCTest

/// The ranking's fixed rank column, a dive not performed, and the lists' width on iPad, on fixture
/// data (Helpers.swift). Each CHECK line names the acceptance item it proves.
final class RowsLayoutTests: XCTestCase {
    private static let omnium = "Omnium de Sainte-Ondine 2026"
    private static let girls1m = "Filles 13-14 1\u{00A0}m Finale"
    private static let girls1mEn = "Girls 13-14 1\u{00A0}m Final"
    /// Made-up divers for the alignment check: the same first letter, and all in club CAVH.
    private static let alignedNames = ["LAMBERT, Iris", "LANDRY, Rose", "LAROCHE, Mia"]
    /// How far right of the rank column's left edge its content can reach at the default text size:
    /// "2 V" ends about 42 points in, and the names start 68 points in (a 56-point column, then 12).
    private static let pastRank: CGFloat = 50
    /// The widest a list's row may be on iPad: the 720-point column and some slack.
    private static let readableLimit: CGFloat = 760

    /// The temporary fixture folder of a test that changes a reply, removed after the test.
    private var fixtureFolder: URL?

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        if let fixtureFolder { try? FileManager.default.removeItem(at: fixtureFolder) }
        fixtureFolder = nil
    }

    @MainActor
    private var device: String {
        isPhone ? "iphone" : "ipad"
    }

    /// A1. Rank 1, "2 V" and HC sit in a column of fixed width, so the names after them start at the
    /// same x. A fixture copy gives the three divers names with the same first letter and the same
    /// club, so only the rank column can move where each row's text starts.
    @MainActor
    func testRankColumnLinesUpNames() throws {
        XCUIDevice.shared.orientation = .portrait
        let fixtures = try alignedNamesCopy()
        let app = launch(fixtures: fixtures)
        openEvent(app, meet: Self.omnium, event: Self.girls1m)
        let rows = Self.alignedNames.map { row(app, "event.row", $0) }
        for (name, row) in zip(Self.alignedNames, rows) {
            XCTAssertTrue(row.waitForExistence(timeout: 10), name)
        }
        XCTAssertTrue(eventually { rows.allSatisfy { $0.isHittable } }, "the three rows on screen")
        let pixels = try Pixels(app.screenshot().image, pointWidth: app.frame.width)
        let first = rows[0].frame
        let rankX = try XCTUnwrap(pixels.firstInk(in: first, from: first.minX), "rank 1 badge")
        var namesX: [CGFloat] = []
        for (name, row) in zip(Self.alignedNames, rows) {
            namesX.append(try XCTUnwrap(pixels.firstInk(in: row.frame, from: rankX + Self.pastRank), name))
        }
        let spread = (namesX.max() ?? 0) - (namesX.min() ?? 0)
        logCheck("A1", "\(device) rank x=\(rankX) names x=\(namesX) spread=\(spread)")
        XCTAssertLessThanOrEqual(spread, 1, "names start at \(namesX)")
        shot(app, "fr", "a1-event-aligned")
    }

    /// A3. A dive not performed shows "Non exécuté" where the judges' scores go and 0.00 points, and
    /// VoiceOver says it once, in French and in English; a performed dive keeps its scores.
    @MainActor
    func testDiveNotPerformed() throws {
        XCUIDevice.shared.orientation = .portrait
        let cases = [
            (language: "fr", event: Self.girls1m,
             label: "Tour 3, 201C, Plongeon arrière, groupé, DD 1.5, Non exécuté, Points 0.00, Cumul 78.20, Rang 1"),
            (language: "en", event: Self.girls1mEn,
             label: "Round 3, 201C, Back dive, tuck, DD 1.5, Not performed, Points 0.00, Total 78.20, Rank 1"),
        ]
        for item in cases {
            let app = launch(language: item.language)
            openEvent(app, meet: Self.omnium, event: item.event)
            let alice = row(app, "event.row", "COURVILLE, Alice")
            XCTAssertTrue(alice.waitForExistence(timeout: 10), "COURVILLE, Alice")
            alice.tap()
            let list = element(app, "entry.list")
            XCTAssertTrue(list.waitForExistence(timeout: 10), "entry.list")
            let performed = row(app, "entry.dive", "5132D")
            XCTAssertTrue(performed.waitForExistence(timeout: 10), "5132D")
            logCheck("A3", "\(device) \(item.language) performed=\"\(performed.label)\"")
            XCTAssertTrue(performed.label.contains("DD 2.2, 7.0, 7.0, 6.5"), performed.label)
            XCTAssertTrue(performed.label.contains("Points 46.20"), performed.label)
            let skipped = row(app, "entry.dive", "201C")
            for _ in 0..<4 where !(skipped.exists && skipped.isHittable) { list.swipeUp() }
            XCTAssertTrue(skipped.exists && skipped.isHittable, "201C on screen")
            logCheck("A3", "\(device) \(item.language) notPerformed=\"\(skipped.label)\"")
            XCTAssertEqual(skipped.label, item.label)
            shot(app, item.language, "a3-dives")
        }
    }

    /// A4. In landscape on iPad the meets list and the ranking run at most `readableLimit` wide,
    /// centred in the space right of the tab sidebar; on iPhone they keep the system's margins.
    @MainActor
    func testListWidth() throws {
        XCUIDevice.shared.orientation = isPhone ? .portrait : .landscapeLeft
        let app = launch()
        let meet = row(app, "meets.row", Self.omnium)
        XCTAssertTrue(meet.waitForExistence(timeout: 10), Self.omnium)
        checkWidth(app, list: element(app, "meets.list"), row: meet, screen: "meets")
        openEvent(app, meet: Self.omnium, event: Self.girls1m)
        let alice = row(app, "event.row", "COURVILLE, Alice")
        XCTAssertTrue(alice.waitForExistence(timeout: 10), "COURVILLE, Alice")
        checkWidth(app, list: element(app, "event.list"), row: alice, screen: "event")
        XCUIDevice.shared.orientation = .portrait
    }

    /// Checks one row against its list, on iPad at most `readableLimit` wide and centred, on iPhone
    /// at least 80% of the list's width (the system's margins); then a screenshot.
    @MainActor
    private func checkWidth(_ app: XCUIApplication, list: XCUIElement, row: XCUIElement, screen: String) {
        XCTAssertTrue(eventually { row.isHittable }, "\(screen) row on screen")
        let listFrame = list.frame
        let rowFrame = row.frame
        // The list spans the whole window and the sidebar covers its leading edge, so the row is
        // centred in the space right of the sidebar. The sidebar's rows sit 16 pt in from each side
        // of it, so its width is their right edge plus their left edge.
        let sidebar = isPhone ? [] : sidebarRows(app)
        let sidebarWidth = (sidebar.map { $0.frame.maxX }.max() ?? 0) + (sidebar.map { $0.frame.minX }.min() ?? 0)
        let offset = rowFrame.midX - (max(listFrame.minX, sidebarWidth) + listFrame.maxX) / 2
        logCheck(
            "A4",
            "\(device) \(screen) list=\(listFrame) sidebar=\(sidebarWidth) row=\(rowFrame) width=\(rowFrame.width) offset=\(offset)")
        if isPhone {
            XCTAssertGreaterThanOrEqual(rowFrame.width, listFrame.width * 0.8, "\(screen): system margins")
            shot(app, "fr", "a4-\(screen)")
        } else {
            XCTAssertGreaterThan(listFrame.width, 900, "\(screen): a landscape iPad list")
            XCTAssertLessThanOrEqual(rowFrame.width, Self.readableLimit, "\(screen): row width")
            XCTAssertLessThanOrEqual(abs(offset), 1, "\(screen): row centred")
            shot(app, "fr", "a4-\(screen)-landscape", screen: true)
        }
    }

    /// A fixture copy whose event gives its three divers the made-up `alignedNames`, all in club
    /// CAVH; its path.
    @MainActor
    private func alignedNamesCopy() throws -> String {
        let folder = FileManager.default.temporaryDirectory.appending(path: "diveten-rows-\(UUID().uuidString)")
        fixtureFolder = folder
        try FileManager.default.copyItem(at: URL(filePath: UITestData.fixtures), to: folder)
        let file = folder.appending(path: "event.json")
        var event = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var entries = try XCTUnwrap(event["entries"] as? [[String: Any]])
        XCTAssertEqual(entries.map { $0["status"] as? String }, ["ranked", "visitor", "exhibition"])
        for (index, name) in Self.alignedNames.enumerated() {
            var divers = try XCTUnwrap(entries[index]["divers"] as? [[String: Any]])
            divers[0]["name"] = name
            entries[index]["divers"] = divers
            entries[index]["club"] = "CAVH"
        }
        event["entries"] = entries
        try JSONSerialization.data(withJSONObject: event).write(to: file)
        logCheck("A1", "\(device) fixture copy \(folder.lastPathComponent)/event.json names=\(Self.alignedNames) club=CAVH")
        return folder.path(percentEncoded: false)
    }
}

/// A portrait screenshot's pixels, to find where a row's drawing starts.
private struct Pixels {
    /// Pixels per point.
    let scale: CGFloat
    let width: Int
    let height: Int
    let bytes: [UInt8]

    /// `pointWidth` is the screen's width in points: the screenshot covers the whole screen.
    init(_ image: UIImage, pointWidth: CGFloat) throws {
        let cgImage = try XCTUnwrap(image.cgImage, "screenshot pixels")
        let width = cgImage.width
        let height = cgImage.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        XCTAssertTrue(drawn, "screenshot bitmap")
        self.scale = CGFloat(width) / pointWidth
        self.width = width
        self.height = height
        self.bytes = bytes
    }

    /// The x, in points, of the first pixel column from `from` (and at least 4 points inside the row)
    /// to 4 points before the row's right edge in which a pixel of the middle half of the row's height
    /// differs from the row's background, its most common colour, by more than 64 in red, green or
    /// blue; `nil` when no column does.
    func firstInk(in frame: CGRect, from: CGFloat) -> CGFloat? {
        let top = max(Int(((frame.midY - frame.height / 4) * scale).rounded()), 0)
        let bottom = min(Int(((frame.midY + frame.height / 4) * scale).rounded()), height)
        let left = max(Int(((frame.minX + 4) * scale).rounded()), 0)
        let right = min(Int(((frame.maxX - 4) * scale).rounded()), width)
        let start = max(Int((from * scale).rounded(.up)), left)
        guard top < bottom, left < right, start < right else { return nil }
        var counts: [UInt32: Int] = [:]
        for y in top..<bottom {
            for x in left..<right {
                counts[color(x, y), default: 0] += 1
            }
        }
        guard let background = counts.max(by: { $0.value < $1.value })?.key else { return nil }
        for x in start..<right {
            for y in top..<bottom where differs(color(x, y), background) {
                return CGFloat(x) / scale
            }
        }
        return nil
    }

    /// The pixel's red, green and blue in one number.
    private func color(_ x: Int, _ y: Int) -> UInt32 {
        let index = (y * width + x) * 4
        return UInt32(bytes[index]) << 16 | UInt32(bytes[index + 1]) << 8 | UInt32(bytes[index + 2])
    }

    private func differs(_ a: UInt32, _ b: UInt32) -> Bool {
        [16, 8, 0].contains { shift in
            abs(Int((a >> UInt32(shift)) & 0xFF) - Int((b >> UInt32(shift)) & 0xFF)) > 64
        }
    }
}
