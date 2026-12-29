import Foundation

typealias FQObject = [String: Any]
extension Dictionary where Key == String, Value == Any {
    fileprivate func str(_ key: String) -> String {
        (self[key] as? String ?? (self[key] as? NSNumber)?.stringValue ?? "").trimmingCharacters(
            in: .whitespacesAndNewlines)
    }
    fileprivate func flag(_ key: String) -> Bool { ["1", "true"].contains(str(key)) }
    fileprivate var paid: Bool { ["needPay", "isPaidPublication", "isPaidStory"].contains(where: flag) }
}

enum FQError: LocalizedError {
    case invalid, incomplete, paid, changed, comments, unavailable, disabled, invalidLink, exhausted
    var errorDescription: String? {
        switch self {
        case .invalidLink: return "请检查番茄作品或作者主页链接。"
        case .exhausted: return "暂时没有更多推荐"
        case .disabled: return "已关闭评论下载，可在设置中调整。"
        case .invalid: return "番茄返回的数据不完整，请稍后重试。"
        case .incomplete: return "部分章节未返回完整正文，已保存下载进度。"
        case .paid: return "目录含付费章节，无法整本下载。"
        case .changed: return "原有章节顺序已变动，已保留本地版本。"
        case .comments: return "部分评论未下载，可稍后补齐。"
        case .unavailable: return "暂时无法连接书源，请重试。"
        }
    }
}

struct FQBook: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var title: String
    var author = ""
    var category = ""
    var cover = ""
    var rating = ""
    var summary = ""
    var writer = ""
    var chapters = 0
    var words = 0
    var serial: Bool?
    var image: URL? { FQAPI.imageURL(cover) }
}
struct FQChapter: Codable, Hashable, Sendable {
    let id: String
    let title: String
}
struct FQCategory: Identifiable {
    let id: String
    let name: String
}
struct FQPage {
    var books: [FQBook]
    var more: Int?
    var writer: String = ""
    var name: String = ""
    var categories: [FQCategory] = []
}
struct FQMessage: Codable, Sendable {
    var name: String
    var text: String
    var likes: Int
    var author: Bool
    var replies: [FQMessage]
    var pictures: [String]
}
struct FQThread: Codable, Sendable {
    let count: Int
    let quote: String
    let rows: [FQMessage]
    var paragraph: Int?
}
enum FQBoard: String, CaseIterable {
    case feed = "为你推荐"
    case premium = "精品推荐"
    case popular = "推荐榜"
    case finished = "完本榜"
    case peak = "巅峰榜"
    case new = "新书榜"
    case reading = "阅读榜"
    var personalized: Bool { self == .feed || self == .premium }
}

struct FQAPI: Sendable {
    static let site = "https://fanqienovel.com"
    static let ugc = "https://api5-normal-sinfonlinec.fqnovel.com/reading/ugc/"
    static let alternate = "https://biek.top/api/fq.php"
    static let shared = FQAPI()
    var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 25
        return URLSession(configuration: config)
    }()
    private static let contentSlots = FQSlots(2)
    static func valid(_ id: String) -> Bool { id.range(of: #"^[0-9]{15,24}$"#, options: .regularExpression) != nil }
    static func validWriter(_ id: String) -> Bool {
        id.range(of: #"^[1-9][0-9]{0,23}$"#, options: .regularExpression) != nil
    }
    static func source(identifier: String?, paths: [String]) -> (id: String, items: [String])? {
        let prefix = site + "/page/"
        guard let identifier, identifier.hasPrefix(prefix), !paths.isEmpty else { return nil }
        let id = String(identifier.dropFirst(prefix.count))
        guard valid(id) else { return nil }
        let items = paths.compactMap { path -> String? in
            guard path.hasPrefix("EPUB/c"), path.hasSuffix(".xhtml") else { return nil }
            let item = String(path.dropFirst(6).dropLast(6))
            return valid(item) ? item : nil
        }
        guard items.count == paths.count, Set(items).count == items.count else { return nil }
        return (id, items)
    }
    static func imageURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw), url.scheme == "https", let host = url.host,
            host.range(
                of: #"^p[0-9]+-(tt|novel(-sign)?|reading-sign)\.(byteimg\.com|bytecdn\.cn|fqnovelpic\.com)$"#,
                options: .regularExpression) != nil
        else { return nil }
        return url
    }
    private static func clean(_ s: String) -> Bool {
        !s.unicodeScalars.contains {
            (0xE000...0xF8FF).contains($0.value) || (0xFFFD...0xFFFF).contains($0.value)
                || ($0.value < 32 && ![9, 10, 13].contains($0.value))
        }
    }
    private func get(_ endpoint: String, _ params: [String: String] = [:]) async throws -> Data {
        try Task.checkCancellation()
        guard var parts = URLComponents(string: endpoint) else { throw FQError.invalid }
        if !params.isEmpty { parts.queryItems = params.map { URLQueryItem(name: $0.key, value: $0.value) } }
        guard let url = parts.url else { throw FQError.invalid }
        var request = URLRequest(url: url)
        if endpoint.contains("/share/") || endpoint.contains("/api/author/search/")
            || endpoint.contains("/api/writer/info")
        {
            request.timeoutInterval = 5
        }
        request.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url?.host == url.host else {
            throw FQError.unavailable
        }
        return data
    }
    private func json(_ endpoint: String, _ params: [String: String], wrapped: Bool = true) async throws -> FQObject {
        let bytes = try await get(endpoint, params)
        guard let root = try JSONSerialization.jsonObject(with: bytes) as? FQObject else { throw FQError.invalid }
        if !wrapped { return root }
        guard root.str("code") == "0", let data = root["data"] as? FQObject else { throw FQError.invalid }
        return data
    }
    private func state(_ path: String, _ key: String, _ params: [String: String] = [:]) async throws -> (FQObject, Bool)
    {
        let html = String(decoding: try await get(Self.site + path, params), as: UTF8.self)
        guard let start = html.range(of: "window.__INITIAL_STATE__=")?.upperBound,
            let end = html.range(of: "</script>", range: start..<html.endIndex)?.lowerBound
        else { throw FQError.invalid }
        // The script can assign more values after the initial JSON object.
        let bytes = html[start..<end].utf8
        var depth = 0
        var quoted = false
        var escaped = false
        var size = 0
        for byte in bytes {
            size += 1
            if escaped {
                escaped = false
                continue
            }
            if quoted && byte == 92 {
                escaped = true
                continue
            }
            if byte == 34 {
                quoted.toggle()
                continue
            }
            if quoted { continue }
            if byte == 123 { depth += 1 }
            if byte == 125 {
                depth -= 1
                if depth == 0 { break }
            }
        }
        var raw = String(decoding: bytes.prefix(size), as: UTF8.self)
        if key == "rank" || key == "author" {
            raw = raw.replacingOccurrences(
                of: #"(:\s*)undefined(?=\s*[,}])"#, with: "$1null", options: .regularExpression)
        }
        guard let dict = try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? FQObject,
            let page = dict[key] as? FQObject
        else { throw FQError.invalid }
        return (page, html.contains("dc027189e0ba4cd.woff"))
    }
    static func row(_ dict: FQObject, author: String = "") -> FQBook? {
        func first(_ names: String...) -> String {
            names.lazy.map { dict.str($0) }.first { !$0.isEmpty } ?? ""
        }
        let id = first("book_id", "bookId")
        let title = FanqieFont.text(first("book_name", "bookName", "title"))
        guard valid(id), !title.isEmpty, clean(title) else { return nil }
        let name = (dict["author"] as? FQObject)?.str("name") ?? first("authorName", "author")
        let tags = dict["category_tags"] as? [String]
        let category = first("category", "categoryName").split(separator: "·").first.map(String.init)
        let status = first("creation_status", "creationStatus")
        return FQBook(
            id: id, title: title, author: FanqieFont.text(name.isEmpty ? author : name),
            category: category?.trimmingCharacters(in: .whitespaces) ?? tags?.first ?? "",
            cover: first("thumb_url", "thumbUrl", "thumbUri", "thumb_uri", "cover_url"),
            rating: first("score", "changdu_profile_score"), summary: FanqieFont.text(first("abstract")),
            writer: first("authorId"), chapters: Int(first("chapterTotal")) ?? 0,
            words: Int(first("wordNumber", "word_number", "word_count")) ?? 0,
            serial: status.isEmpty ? nil : status == "1")
    }
    private func books(_ value: Any?, author: String = "") throws -> [FQBook] {
        guard let list = value as? [FQObject] else { throw FQError.invalid }
        var ids = Set<String>()
        return list.compactMap { Self.row($0, author: author) }.filter { ids.insert($0.id).inserted }
    }
    func details(_ id: String) async throws -> FQBook {
        guard Self.valid(id) else { throw FQError.invalid }
        let (page, _) = try await state("/page/" + id, "page")
        guard let item = Self.row(page), item.id == id, item.chapters > 0 else { throw FQError.invalid }
        return item
    }
    func search(_ query: String, offset: Int) async throws -> FQPage {
        if let link = URL(string: query), let host = link.host {
            let path = link.pathComponents
            guard ["fanqienovel.com", "www.fanqienovel.com"].contains(host.lowercased()), path.count == 3
            else { throw FQError.invalidLink }
            let id = path[2]
            if path[1] == "author-page", Self.validWriter(id) {
                return try await writer(id, name: "", index: offset)
            }
            guard path[1] == "page", Self.valid(id) else { throw FQError.invalidLink }
            return FQPage(books: [try await details(id)])
        }
        let data = try await json(
            "https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/",
            ["aid": "1967", "q": query, "offset": String(offset)])
        let rows = try books(data["ret_data"])
        let next = Int(data.str("offset")) ?? 0
        var page = FQPage(books: rows, more: data.flag("has_more") && next > offset ? next : nil)
        if offset == 0, let id = await lookup(query, rows: rows) {
            page.writer = id
            page.name = query
        }
        return page
    }
    private func lookup(_ name: String, rows: [FQBook]) async -> String? {
        if let item = rows.first(where: { $0.author == name }), let info = try? await details(item.id),
            info.author == name, Self.validWriter(info.writer)
        {
            return info.writer
        }
        guard
            let data = try? await json(
                Self.site + "/api/author/search/search_book/v1",
                [
                    "filter": "127,127,127,127", "query_word": name, "query_type": "0", "page_index": "0",
                    "page_count": "10",
                ], wrapped: false)["data"] as? FQObject
        else { return nil }
        for key in ["author_data", "author_info", "author"] {
            guard let info = data[key] as? FQObject else { continue }
            let id = info.str("user_id").isEmpty ? info.str("id") : info.str("user_id")
            if Self.validWriter(id), let result = try? await json(Self.site + "/api/writer/info", ["id": id]),
                FanqieFont.text(result.str("username")) == name
            {
                return id
            }
        }
        return nil
    }
    func writer(_ id: String, name: String, index: Int) async throws -> FQPage {
        guard Self.validWriter(id) else { throw FQError.invalid }
        let listing: FQObject
        var author = name
        if index == 0 {
            let (page, _) = try await state("/author-page/" + id, "author")
            let user = page["userInfo"] as? FQObject ?? [:]
            author = FanqieFont.text(user.str("username").isEmpty ? user.str("name") : user.str("username"))
            listing = page["bookListRes"] as? FQObject ?? [:]
        } else {
            listing = try await json(Self.site + "/api/writer/book_list", ["id": id, "page_index": String(index)])
        }
        let rows = try books(listing["book_list"], author: author)
        return FQPage(
            books: rows, more: (Int(listing.str("total_count")) ?? 0) > (index + 1) * 10 ? index + 1 : nil,
            writer: id, name: author)
    }
    func board(_ kind: FQBoard, gender: Int, offset: Int, category: String = "") async throws -> FQPage {
        if kind == .new || kind == .reading {
            guard category.isEmpty || Int(category) != nil else { throw FQError.invalid }
            let suffix = category.isEmpty ? "" : "_" + category
            let (rank, _) = try await state(
                "/rank/\(gender)_\(kind == .new ? 1 : 2)" + suffix, "rank", ["offset": String(offset)])
            let choices =
                (rank["rankCategoryTypeList"] as? FQObject)?[gender == 1 ? "male" : "female"] as? [FQObject] ?? []
            let categories = choices.compactMap { entry -> FQCategory? in
                let id = entry.str("id")
                let name = entry.str("name")
                return Int(id) == nil || name.isEmpty ? nil : FQCategory(id: id, name: name)
            }
            var rows = try books(rank["book_list"])
            if let name = categories.first(where: { $0.id == category })?.name {
                for i in rows.indices where rows[i].category.isEmpty { rows[i].category = name }
            }
            let total = min(Int(rank.str("total_num")) ?? 1000, 1000)
            return FQPage(
                books: rows, more: rows.count == 10 && offset + 10 < total ? offset + 10 : nil, categories: categories)
        }
        if kind == .peak {
            let root = try await json(
                Self.site + "/api/author/misc/top_book_list/v1/", ["limit": "200", "offset": "0"], wrapped: false)
            return FQPage(books: try books(root["book_list"]))
        }
        let data = try await json(
            Self.site + "/reading/bookapi/bookmall/cell/change/v:version/",
            [
                "aid": "1967", "iid": "0", "version_code": "73090", "update_version_code": "73090",
                "cell_gender": "1", "change_type": "1", "cell_id": "6800923207869136909",
                "cell_sub_id": kind == .finished ? "1" : "0", "offset": "0", "limit": "30",
            ])
        let cell = (data["cell_view"] as? FQObject)?["cell_data"] as? [FQObject]
        return FQPage(books: try books(cell?.first?["book_data"]))
    }
    private func library(_ gender: Int, _ category: Int, _ length: Int, _ status: Int, _ page: Int) async -> [String] {
        let result = try? await json(
            Self.site + "/api/author/library/book_list/v0/",
            [
                "page_count": "18", "book_type": "-1", "sort": "1", "gender": String(gender),
                "category_id": String(category),
                "word_count": String(length), "creation_status": String(status), "page_index": String(page),
            ])
        let books = result?["book_list"] as? [FQObject] ?? []
        return books.sorted {
            (Int($0.str("last_chapter_time")) ?? 0) > (Int($1.str("last_chapter_time")) ?? 0)
        }.map { $0.str("book_id") }.filter(Self.valid)
    }

    private func subject(_ gender: Int, seed: Int, topics: Set<String>) async -> [String] {
        let root = try? await json(
            Self.site + "/api/author/book/category_list/v0/", ["gender": String(gender)], wrapped: false)
        let options = (root?["data"] as? [FQObject] ?? []).filter { $0.str("label") == "主分类" }
        let preferred = options.filter { topics.contains($0.str("name")) }
        let available = preferred.isEmpty ? options : preferred
        let category = available.isEmpty ? -1 : Int(available[seed % available.count].str("category_id")) ?? -1
        return await library(gender, category, -1, -1, seed % 8)
    }

    static func select(_ rows: [FQBook], premium: Bool) -> [FQBook] {
        let rated = rows.sorted { (Double($0.rating) ?? 0) > (Double($1.rating) ?? 0) }
        if premium { return Array(rated.prefix(20)) }
        let top = Array(rated.prefix(16))
        let selected = Set(top.map(\.id))
        return top + rows.filter { !selected.contains($0.id) }.prefix(4)
    }

    func recent(turn: Int, premium: Bool, excluding: Set<String> = [], topics: Set<String> = []) async throws
        -> [FQBook]
    {
        let cycle = Int(Date().timeIntervalSince1970 / 21600)
        let gender = (cycle + turn) % 2
        let lengths = premium ? [4, 3, 4, 2] : [2, 3, 1, -1, 4, 0]
        async let updated = library(gender, -1, premium ? 4 : -1, -1, turn % 100)
        async let rotated = library(
            1 - gender, -1, lengths[(turn + cycle) % lengths.count], turn % 3 == 1 ? 0 : -1, (cycle + turn * 7) % 45)
        async let topic = subject((cycle / 2 + turn) % 2, seed: cycle + turn, topics: turn % 3 == 2 ? [] : topics)
        let pages = await [updated, rotated, topic]
        var known = excluding
        var ids = [String]()
        for i in 0..<18 {
            for page in pages where page.indices.contains(i) && known.insert(page[i]).inserted { ids.append(page[i]) }
        }
        let window = Array(ids.prefix(premium ? 40 : 30))
        var results = [String: FQBook]()
        await withTaskGroup(of: FQBook?.self) { group in
            for (i, id) in window.enumerated() {
                if Task.isCancelled { break }
                if i >= 5, let value = await group.next() ?? nil { results[value.id] = value }
                group.addTask {
                    let root = try? await json(
                        "https://api.fqnovel.com/novel_ug/share/landing_page",
                        [
                            "aid": "1967", "book_id": id, "series_id": "0", "share_type": "11",
                            "performance_optimization": "1",
                        ], wrapped: false)
                    guard var fields = (root?["data"] as? FQObject)?["book_data"] as? FQObject else { return nil }
                    fields["book_id"] = id
                    return Self.row(fields)
                }
            }
            for await row in group { if let row { results[row.id] = row } }
        }
        try Task.checkCancellation()
        return Self.select(window.compactMap { results[$0] }, premium: premium)
    }

    func directory(_ book: FQBook) async throws -> [FQChapter] {
        let data = try await json(Self.site + "/api/reader/directory/detail", ["bookId": book.id])
        guard let sections = data["chapterListWithVolume"] as? [[FQObject]] else { throw FQError.invalid }
        var result = [FQChapter]()
        var seen = Set<String>()
        for row in sections.joined() {
            if row.paid { throw FQError.paid }
            let id = row.str("itemId")
            let title = row.str("title")
            guard Self.valid(id), seen.insert(id).inserted, !title.isEmpty else { throw FQError.invalid }
            result.append(FQChapter(id: id, title: title))
        }
        guard !result.isEmpty, result.count >= book.chapters else { throw FQError.invalid }
        return result
    }
    static func normalized(_ s: String) -> String { s.filter { !$0.isWhitespace } }

    // The app may quote only part of a paragraph or split the web edition differently.
    static func anchor(_ quote: String, at index: Int, in lines: [String]) -> Int? {
        let text = normalized(quote)
        guard !text.isEmpty else { return nil }
        if lines.indices.contains(index), lines[index] == text { return index }
        guard text.count >= 8 else { return nil }
        let matches = lines.indices.filter { lines[$0].contains(text) }
        return matches.count == 1 ? matches[0] : nil
    }
    static func paragraphs(_ html: String) -> [String] {
        guard !html.contains("PGC_VOICE"), html.range(of: #"(?i)<p\b"#, options: .regularExpression) != nil,
            html.range(of: #"(?i)<(script|iframe|form)\b"#, options: .regularExpression) == nil
        else { return [] }
        let plain = html.replacingOccurrences(of: #"(?i)</?p\b[^>]*>"#, with: "\n", options: .regularExpression)
            .replacingOccurrences(
                of: #"(?is)<(head|h[1-6])\b[^>]*>.*?</\1>|<[^>]+>"#, with: "", options: .regularExpression)
        return plain.components(separatedBy: "\n").compactMap { raw in
            var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if s.contains("&") {
                for (k, v) in [
                    ("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&apos;", "'"), ("&#39;", "'"),
                    ("&amp;", "&"),
                ] {
                    s = s.replacingOccurrences(of: k, with: v)
                }
            }
            return s.isEmpty ? nil : s
        }
    }
    static func complete(_ raw: String, preview: String, minimum: Double) throws -> [String] {
        guard raw.range(of: #"(?i)</(html|body|article|p)>$"#, options: .regularExpression) != nil else {
            throw FQError.incomplete
        }
        let body = paragraphs(raw)
        let full = normalized(body.joined())
        guard !preview.isEmpty, full.hasPrefix(preview.prefix(64)), clean(full),
            Double(full.count) >= minimum, full.count > preview.count
        else { throw FQError.incomplete }
        return body
    }

    private func retry<T>(_ operation: () async throws -> T) async throws -> T {
        for n in 0..<3 {
            try Task.checkCancellation()
            do { return try await operation() } catch FQError.paid { throw FQError.paid } catch {
                if n == 2 { throw error }
                try await Task.sleep(for: .seconds(n == 0 ? 2 : 5))
            }
        }
        throw FQError.incomplete
    }
    func body(book: String, item: String) async throws -> [String] {
        guard Self.valid(book), Self.valid(item) else { throw FQError.invalid }
        let (reader, mapped) = try await retry { try await state("/reader/" + item, "reader") }
        guard let chapter = reader["chapterData"] as? FQObject, chapter.str("bookId") == book,
            chapter.str("itemId") == item,
            let expected = Double(chapter.str("chapterWordNumber")), expected > 0
        else { throw FQError.invalid }
        if chapter.paid { throw FQError.paid }
        let raw = chapter.str("content")
        let lines = Self.paragraphs(mapped ? FanqieFont.text(raw) : raw)
        let preview = Self.normalized(lines.joined())
        guard !preview.isEmpty, Self.clean(preview) else { throw FQError.incomplete }
        let minimum = max(expected * 0.8, (expected - Double(chapter.str("title").count)) * 0.96)
        if (chapter["isChapterLock"] as? Bool) == false && Double(preview.count) >= minimum { return lines }
        return try await retry {
            try await Self.contentSlots.perform {
                let result = try await json(Self.alternate, ["action": "content", "item_id": item], wrapped: false)
                guard result.str("code") == "0" else { throw FQError.incomplete }
                return try Self.complete(result.str("content"), preview: preview, minimum: minimum)
            }
        }
    }
    func marks(book: String, item: String) async throws -> [Int] {
        let data = try await json(
            Self.ugc + "idea/list/v/", ["aid": "1967", "book_id": book, "item_id": item, "item_version": "0"])
        guard data.keys.contains("idea_data") else { throw FQError.invalid }
        return (data["idea_data"] as? [String: FQObject] ?? [:]).compactMap { key, row in
            guard let i = Int(key), i >= 0, (Int(row.str("idea_count")) ?? 0) > 0 else { return nil }
            return i
        }.sorted()
    }
    static func message(_ row: FQObject, reply: Bool = false) -> FQMessage {
        let user = row["user_info"] as? FQObject ?? [:]
        let replies =
            reply ? [] : (row["detail_reply_list"] as? [FQObject] ?? []).prefix(3).map { message($0, reply: true) }
        let images = (row["image_url"] as? [String] ?? []).filter { imageURL($0) != nil }
        return FQMessage(
            name: user.str("user_name").isEmpty ? "番茄读者" : user.str("user_name"),
            text: row.str("text"), likes: Int(row.str("digg_count")) ?? 0,
            author: row.flag("author") || user.flag("is_author"), replies: replies, pictures: images)
    }
    func comments(book: String, item: String, index: Int, limit: Int) async throws -> FQThread {
        var params = ["aid": "1967", "book_id": book, "item_id": item]
        if index >= 0 { params.merge(["para_index": String(index), "item_version": "0", "sort": "1"]) { $1 } }
        let endpoint = Self.ugc + (index < 0 ? "novel_comment/item/v2/" : "idea/comment_list/v/")
        var rows = [FQMessage]()
        var seen = Set<String>()
        var offset = 0
        var count = 0
        var quote = ""
        while rows.count < limit {
            params["offset"] = String(offset)
            params["count"] = String(min(50, limit - rows.count))
            let data = try await json(endpoint, params)
            guard let total = Int(data.str(index < 0 ? "comment_cnt" : "count")) else { throw FQError.invalid }
            if offset == 0 {
                count = total
                quote = data.str("para_src_content")
            }
            let previous = rows.count
            for row in data[index < 0 ? "comment" : "comments"] as? [FQObject] ?? [] {
                guard row.str("book_id") == book, row.str("group_id") == item,
                    seen.insert(row.str("comment_id")).inserted
                else { continue }
                if index >= 0, let pos = (row["comment_pos"] as? FQObject)?.str("start_para_index"),
                    !pos.isEmpty && Int(pos) != index
                {
                    continue
                }
                rows.append(Self.message(row))
                if rows.count == limit { break }
            }
            guard rows.count > previous, data.flag("has_more"), let next = Int(data.str("next_offset")), next > offset
            else { break }
            offset = next
        }
        return FQThread(count: count, quote: quote, rows: rows)
    }
}

// FIFO across simultaneous books. A retry waits outside the shared slots.
actor FQSlots {
    private var free: Int
    private var waiting: [(id: UUID, slot: CheckedContinuation<Bool, Never>)] = []
    private func cancel(_ id: UUID) {
        guard let index = waiting.firstIndex(where: { $0.id == id }) else { return }
        waiting.remove(at: index).slot.resume(returning: false)
    }
    init(_ count: Int) { free = count }
    func perform<T: Sendable>(_ work: @Sendable () async throws -> T) async throws -> T {
        try Task.checkCancellation()
        if free > 0 {
            free -= 1
        } else {
            let id = UUID()
            let acquired = await withTaskCancellationHandler(
                operation: {
                    await withCheckedContinuation { waiting.append((id, $0)) }
                }, onCancel: { Task { await self.cancel(id) } })
            guard acquired else { throw CancellationError() }
        }
        defer {
            if waiting.isEmpty { free += 1 } else { waiting.removeFirst().slot.resume(returning: true) }
        }
        try Task.checkCancellation()
        return try await work()
    }
}
