import Foundation
import XCTest

@testable import PageBetweenCore

final class FanqieTests: XCTestCase {
    func testPreviewAndVerification() throws {
        XCTAssertEqual(FanqieFont.text("\u{E3E9}家"), "在家")
        let sample = "<html><head><title>标题</title></head><body><h1>标题</h1><p>开头&amp;正文</p><p>第二段</p></body></html>"
        XCTAssertEqual(try FQAPI.complete(sample, preview: "开头", minimum: 8), ["开头&正文", "第二段"])
        for raw in [
            "<p>开头</p>", "<p>开头\u{FFFD}还有更多内容</p>", "<p>不匹配的长正文不应保存</p>", "<p>开头内容不完整",
            "<script>alert(2)</script><p>开头这是伪造的正文</p>",
        ] {
            XCTAssertThrowsError(try FQAPI.complete(raw, preview: "开头", minimum: 5))
        }
    }

    func testSplitParagraphAnchors() {
        let lines = ["开头", "这里是长段落里第一处引文。这里是第二处引文。", "这里是第二处引文。后续"]
        XCTAssertEqual(FQAPI.anchor("开头", at: 0, in: lines), 0)
        XCTAssertEqual(FQAPI.anchor("这里是长段落里 第一处引文。", at: 3, in: lines), 1)
        XCTAssertNil(FQAPI.anchor("这里是第二处引文。", at: 2, in: lines))
        XCTAssertNil(FQAPI.anchor("第一处", at: 1, in: lines))
        XCTAssertNil(FQAPI.anchor("", at: 1, in: lines))
    }

    func testRecognizesOnlyPageBetweenChapterPaths() {
        let id = "1234567890123456789"
        let identifier = FQAPI.site + "/page/" + id
        let file = "EPUB/c" + id + ".xhtml"
        XCTAssertEqual(FQAPI.source(identifier: identifier, paths: [file])?.items, [id])
        XCTAssertNil(FQAPI.source(identifier: "https://example.org/page/" + id, paths: [file]))
        XCTAssertNil(FQAPI.source(identifier: identifier, paths: [file, file]))
        XCTAssertNil(FQAPI.source(identifier: identifier, paths: ["EPUB/../c" + id + ".xhtml"]))
    }

    func testHarvestKeepsRecentAndHighRatedBooks() {
        let rows = (0..<30).map { FQBook(id: String($0), title: String($0), rating: $0 < 10 ? "7.9" : "9.2") }
        let picks = FQAPI.select(rows, premium: false)
        XCTAssertEqual(picks.count, 20)
        XCTAssertEqual(picks.suffix(4).map(\.id), ["0", "1", "2", "3"])
        XCTAssertTrue(picks.prefix(16).allSatisfy { $0.rating == "9.2" })
        XCTAssertTrue(FQAPI.select(rows, premium: true).allSatisfy { $0.rating == "9.2" })
    }

    func testCancelQueuedWorkDoesNotConsumeASlot() async throws {
        let slots = FQSlots(1)
        let (ready, started) = AsyncStream<Void>.makeStream()
        let (release, finish) = AsyncStream<Void>.makeStream()
        let first = Task {
            try await slots.perform {
                started.finish()
                for await _ in release {}
            }
        }
        for await _ in ready {}
        let waiting = Task { try await slots.perform { XCTFail("Cancelled job should not start") } }
        await Task.yield()
        waiting.cancel()
        do {
            try await waiting.value
            XCTFail("Expected cancellation")
        } catch is CancellationError {}
        finish.finish()
        try await first.value
        let result = try await slots.perform { 1 }
        XCTAssertEqual(result, 1)
    }

    func testRecommendationDecisionsAndExpiry() throws {
        var feed = FQFeed()
        let books = (0..<30).map {
            FQBook(
                id: String(1_234_567_890_123_456_780 + $0), title: "故事\($0)", author: "作者\($0)", category: "类型\($0%10)",
                rating: $0 % 3 == 0 ? "8" : "9.2")
        }
        feed.add(books + books)
        feed.feedback(books[2], "hide")
        feed.feedback(books[2], "view")
        feed.blocked.insert(books[1].author)
        feed.seen = [books[4].id]
        XCTAssertEqual(feed.pool.count, 30)
        XCTAssertEqual(feed.signals.first?.action, "hide")
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let bundleURL = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bundle")
        try FileManager.default.createDirectory(at: bundleURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: bundleURL) }
        for file in ["fanqie-pool.mjs", "fanqie-engine.mjs"] {
            try FileManager.default.copyItem(
                at: root.appendingPathComponent("ui/" + file), to: bundleURL.appendingPathComponent(file))
        }
        let picked = try feed.draw(
            library: [], premium: true, excluding: [books[5].id], bundle: XCTUnwrap(Bundle(url: bundleURL)))
        XCTAssertFalse(picked.isEmpty)
        XCTAssertTrue(picked.allSatisfy { $0.rating == "9.2" && !books.prefix(6).contains($0) })
        XCTAssertTrue(Dictionary(grouping: picked, by: \.category).values.allSatisfy { $0.count <= 2 })
        feed.add([], now: Date().addingTimeInterval(8 * 86400))
        XCTAssertTrue(feed.pool.isEmpty)
    }

    func testNewChaptersKeepIdentityAndRecords() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let repo = try LibraryRepository(root: root)
        let id = UUID()
        let sample = FQBook(id: "1234567890123456789", title: "湖畔", author: "晴川")
        let temp = root.appendingPathComponent("sample.epub")
        try Data("sample 1".utf8).write(to: temp)
        try await repo.publishNovel(temp, id: id, source: sample, count: 1)
        try await repo.saveLocation(id, locator: "{}", progress: 0.6, chapter: "湖畔")
        try await repo.toggleBookmark(id, title: "书签", locator: "{}")
        try Data("sample 2".utf8).write(to: temp)
        try await repo.publishNovel(temp, id: id, source: sample, count: 2)
        try await repo.saveLocation(id, locator: "{}", progress: 0.6, chapter: "湖畔", chapterCount: 1)
        let restored = try LibraryRepository(root: root)
        let books = await restored.books()
        XCTAssertEqual(books.count, 1)
        XCTAssertEqual(books.first?.id, id)
        XCTAssertEqual(books.first?.locator, "{}")
        XCTAssertEqual(books.first?.progress, 0.3)
        XCTAssertEqual(books.first?.bookmarks.count, 1)
        XCTAssertEqual(books.first?.fanqieCount, 2)
    }
}
