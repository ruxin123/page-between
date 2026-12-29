import Foundation
import JavaScriptCore

struct FQFeed: Codable, Sendable {
    struct Candidate: Codable, Sendable {
        var book: FQBook
        var time: Date
    }
    struct Signal: Codable, Sendable {
        var book: FQBook
        var action: String
        var time: Date
    }
    var signals: [Signal] = []
    var reduced: [String: Date] = [:]
    var blocked: Set<String> = []
    var seen: [String] = []
    var pool: [Candidate] = []
    var turn = 0

    mutating func feedback(_ item: FQBook, _ action: String) {
        if action == "view", signals.contains(where: { $0.book.id == item.id }) { return }
        signals.removeAll { $0.book.id == item.id }
        if action.isEmpty {
            seen.removeAll { $0 == item.id }
        } else {
            signals.insert(Signal(book: item, action: action, time: Date()), at: 0)
        }
    }
    mutating func add(_ books: [FQBook], now: Date = Date()) {
        var ids = Set<String>()
        let new = books.map { Candidate(book: $0, time: now) }
        pool = Array(
            (new + pool).filter { now.timeIntervalSince($0.time) < 7 * 86400 && ids.insert($0.book.id).inserted }
                .prefix(2000))
        reduced = reduced.filter { $0.value > now }
    }
    // Execute the same bundled ranking functions as the desktop; only data crosses the bridge.
    func draw(library: [MobileBook], premium: Bool, excluding: Set<String>, bundle: Bundle = .main) throws -> [FQBook] {
        func dictionary(_ b: FQBook) -> FQObject {
            [
                "ref": b.id, "author": b.author, "title": b.title, "category": b.category, "rating": b.rating,
                "description": b.summary,
            ]
        }
        let owned: [FQObject] = library.compactMap { book in
            guard let id = book.fanqieID else { return nil }
            return [
                "ref": id, "author": book.author, "title": book.title, "category": book.fanqieCategory ?? "",
                "progress": book.progress, "at": (book.lastOpened ?? book.importedAt).timeIntervalSince1970 * 1000,
            ]
        }
        let rows: [FQObject] = pool.map {
            var r = dictionary($0.book)
            r["enteredAt"] = $0.time.timeIntervalSince1970 * 1000
            r["expiresAt"] = ($0.time.timeIntervalSince1970 + 7 * 86400) * 1000
            return r
        }
        let actions: [FQObject] = signals.map {
            var s = dictionary($0.book)
            s["action"] = $0.action
            s["at"] = $0.time.timeIntervalSince1970 * 1000
            return s
        }
        var rules: [FQObject] = blocked.map { ["kind": "author", "name": $0] }
        for (name, date) in reduced {
            rules.append(["kind": "category", "name": name, "until": date.timeIntervalSince1970 * 1000])
        }
        guard let js = JSContext() else { throw FQError.invalid }
        var code = ""
        for file in ["fanqie-pool", "fanqie-engine"] {
            guard let url = bundle.url(forResource: file, withExtension: "mjs") else { throw FQError.invalid }
            let module = try String(contentsOf: url, encoding: .utf8)
            code +=
                module.components(separatedBy: "\n").filter { !$0.hasPrefix("import ") }.joined(separator: "\n")
                .replacingOccurrences(of: "export function ", with: "function ") + "\n"
        }
        let draw = js.evaluateScript(code + "\n(input => prepare(input).draw({}).map(r=>r.ref))")
        let input: FQObject = [
            "rows": rows, "books": owned, "rules": rules, "signals": actions,
            "seen": Array(excluding.union(seen)), "now": Date().timeIntervalSince1970 * 1000, "premium": premium,
        ]
        guard let ids = draw?.call(withArguments: [input])?.toArray() as? [String] else { throw FQError.invalid }
        return ids.compactMap { id in pool.first { $0.book.id == id }?.book }
    }
}
