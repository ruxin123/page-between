import ImageIO
import ReadiumZIPFoundation
import SwiftUI

struct FQJob: Codable, Identifiable {
    var book: FQBook
    var uuid: UUID
    var done = 0
    var total = 0
    var commentOnly = false
    var commentsDone: Int?
    var commentStart: Int?
    var status = "等待下载"
    var id: String { book.id }
}

struct FQFiles: Sendable {
    let folder: URL
    init(_ root: URL, _ uuid: UUID) {
        folder = root.appendingPathComponent("books/\(uuid.uuidString)/fanqie")
    }
    func read<T: Decodable>(_ name: String, as: T.Type) -> T? {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }
    func save<T: Encodable>(_ value: T, _ name: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: folder.appendingPathComponent(name), options: .atomic)
    }
    func body(_ id: String) -> [String]? {
        guard FQAPI.valid(id), let lines = read(id + ".json", as: [String].self), !lines.isEmpty else { return nil }
        return lines
    }
    func discussions(_ id: String) -> [Int: FQThread] {
        guard FQAPI.valid(id) else { return [:] }
        return read(id + "-comments.json", as: [Int: FQThread].self) ?? [:]
    }
    // Imported desktop EPUBs already contain the chapters. Expand them only for an explicit update.
    func index(_ source: URL, chapters: [FQChapter]) async throws {
        let missing = Set(chapters.filter { body($0.id) == nil }.map { "EPUB/c" + $0.id + ".xhtml" })
        guard !missing.isEmpty else { return }
        let archive = try await Archive(url: source, accessMode: .read)
        let temp = folder.appendingPathComponent("." + UUID().uuidString)
        var processed = Set<String>()
        for entry in try await archive.entries() where missing.contains(entry.path) {
            try Task.checkCancellation()
            guard entry.type == .file, entry.uncompressedSize <= 4 * 1024 * 1024, processed.insert(entry.path).inserted
            else { throw FQError.changed }
            defer { try? FileManager.default.removeItem(at: temp) }
            guard try await archive.extract(entry, to: temp) == entry.checksum else { throw FQError.changed }
            let lines = FQAPI.paragraphs(try String(contentsOf: temp, encoding: .utf8))
            guard !lines.isEmpty else { throw FQError.changed }
            try save(lines, String(entry.path.dropFirst(6).dropLast(6)) + ".json")
        }
        guard processed == missing else { throw FQError.changed }
    }
    func publish(_ chapters: [FQChapter], book: FQBook, uuid: UUID, repository: LibraryRepository) async throws {
        let output = folder.appendingPathComponent(".\(UUID().uuidString).epub")
        defer { try? FileManager.default.removeItem(at: output) }
        let content = try chapters.map { chapter in
            guard let lines = body(chapter.id) else { throw FQError.incomplete }
            let heading = "<h1 data-fq=\"\(chapter.id)\">\(TextChapters.escape(chapter.title))</h1>"
            let text = lines.map { "<p>\(TextChapters.escape($0))</p>" }.joined()
            return EPUBChapter(title: chapter.title, body: heading + text)
        }
        try await TextEPUB.create(
            content: EPUBContent(title: book.title, author: book.author, language: "zh", chapters: content),
            destination: output, novel: (book.id, chapters.map(\.id)))
        try Task.checkCancellation()
        try await repository.publishNovel(output, id: uuid, source: book, count: chapters.count)
    }
    func cover(_ book: FQBook) async {
        let target = folder.deletingLastPathComponent().appendingPathComponent("cover.jpg")
        guard !FileManager.default.fileExists(atPath: target.path), let url = book.image,
            let (data, _) = try? await URLSession.shared.data(from: url),
            let image = UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 480, height: 680)),
            let jpeg = image.jpegData(compressionQuality: 0.82)
        else { return }
        try? jpeg.write(to: target, options: .atomic)
    }
    private static let imageSlots = FQSlots(3)
    private static let threadSlots = FQSlots(6)
    private func localize(_ message: FQMessage) async throws -> FQMessage {
        var row = message
        row.pictures = []
        var seen = Set<String>()
        for raw in message.pictures {
            guard let url = FQAPI.imageURL(raw), seen.insert(String(url.path.prefix { $0 != "~" })).inserted else {
                continue
            }
            try Task.checkCancellation()
            if let name = try? await Self.imageSlots.perform({
                let (data, _) = try await URLSession.shared.data(from: url)
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                    let thumbnail = CGImageSourceCreateThumbnailAtIndex(
                        source, 0,
                        [
                            kCGImageSourceCreateThumbnailFromImageAlways: true,
                            kCGImageSourceThumbnailMaxPixelSize: 360,
                        ] as CFDictionary), let jpeg = UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.76)
                else { throw FQError.invalid }
                let name = UUID().uuidString + ".jpg"
                try jpeg.write(to: folder.appendingPathComponent(name), options: .atomic)
                return name
            }) {
                row.pictures.append(name)
            }
        }
        row.replies = []
        for reply in message.replies { row.replies.append(try await localize(reply)) }
        return row
    }
    func snapshot(_ api: FQAPI, book: String, chapter: String, limit: Int) async throws {
        guard limit > 0, let lines = body(chapter) else { throw FQError.comments }
        let complete = chapter + "-complete"
        if read(complete, as: Bool.self) == true { return }
        var saved = discussions(chapter)
        let marks = try await api.marks(book: book, item: chapter)
        let indices = ([-1] + marks).filter { saved[$0] == nil }
        let normalized = lines.map(FQAPI.normalized)
        var failed = false
        await withTaskGroup(of: (Int, FQThread)?.self) { group in
            for i in indices {
                group.addTask {
                    try? await Self.threadSlots.perform {
                        let thread = try await api.comments(book: book, item: chapter, index: i, limit: limit)
                        let position = i < 0 ? -1 : FQAPI.anchor(thread.quote, at: i, in: normalized)
                        guard position != nil else { return (i, FQThread(count: 0, quote: "", rows: [])) }
                        var rows = [FQMessage]()
                        for row in thread.rows { rows.append(try await localize(row)) }
                        return (i, FQThread(count: thread.count, quote: thread.quote, rows: rows, paragraph: position))
                    }
                }
            }
            for await result in group {
                if let (i, thread) = result { saved[i] = thread } else { failed = true }
            }
        }
        try Task.checkCancellation()
        try save(saved, chapter + "-comments.json")
        if failed { throw FQError.comments }
        try save(true, complete)
    }
}

@MainActor final class FQDownloads: ObservableObject {
    @Published private(set) var jobs: [FQJob] = []
    @Published private(set) var active = Set<String>()
    private var tasks: [String: Task<Void, Never>] = [:]
    private static let books = FQSlots(3)
    private static let chapters = FQSlots(12)
    private let api: FQAPI
    private let savedJobs: URL
    private unowned let store: LibraryStore

    init(_ store: LibraryStore, api: FQAPI) {
        self.store = store
        self.api = api
        savedJobs = store.repository.root.appendingPathComponent("fanqie-jobs.json")
        if let data = try? Data(contentsOf: savedJobs), let list = try? JSONDecoder().decode([FQJob].self, from: data) {
            jobs = list.filter { FQAPI.valid($0.id) }.map { job in
                var job = job
                if job.status != "已完成" { job.status = "已暂停" }
                return job
            }
        }
    }
    private func persist() {
        if let data = try? JSONEncoder().encode(jobs) { try? data.write(to: savedJobs, options: .atomic) }
    }
    private func update(_ id: String, _ edit: (inout FQJob) -> Void) {
        guard let i = jobs.firstIndex(where: { $0.id == id }) else { return }
        edit(&jobs[i])
        persist()
    }
    func pause(_ id: String) { tasks[id]?.cancel() }
    func clear(_ id: String) {
        guard !active.contains(id) else { return }
        jobs.removeAll { $0.id == id }
        persist()
    }
    func start(_ book: FQBook, comments: Bool = false) {
        guard !active.contains(book.id), FQAPI.valid(book.id) else { return }
        let current = store.books.first { $0.fanqieID == book.id }
        let old = jobs.first { $0.id == book.id }
        var job = FQJob(book: book, uuid: current?.id ?? old?.uuid ?? UUID(), commentOnly: comments)
        if let old, old.commentOnly == comments {
            job.done = old.done
            job.total = old.total
            if old.status != "已完成" { job.commentStart = old.commentStart }
        }
        jobs.removeAll { $0.id == book.id }
        jobs.insert(job, at: 0)
        active.insert(job.id)
        persist()
        tasks[job.id] = Task {
            do {
                let request = job
                try await Self.books.perform { try await self.download(request) }
                try Task.checkCancellation()
                update(job.id) {
                    $0.status = "已完成"
                    $0.commentsDone = nil
                }
            } catch {
                let message = Task.isCancelled ? "已暂停" : error.localizedDescription
                update(job.id) { $0.status = message }
            }
            active.remove(job.id)
            tasks[job.id] = nil
            persist()
        }
    }
    private func download(_ job: FQJob) async throws {
        let library = store.repository
        let files = FQFiles(library.root, job.uuid)
        let old = await library.books(includingDeleted: true).first { $0.id == job.uuid }
        if old?.deletedAt != nil { throw LibraryFailure.missingBook }
        let published = old?.fanqieCount ?? 0
        let previous = files.read("directory.json", as: [FQChapter].self) ?? []
        let limit = UserDefaults.standard.object(forKey: "fq.download") as? Int ?? 20
        guard previous.count >= published, published >= 0, previous.allSatisfy({ FQAPI.valid($0.id) }) else {
            throw FQError.changed
        }
        if let old, published > 0, old.readingFile == "original.epub" {
            update(job.id) { $0.status = "整理本地章节" }
            try await files.index(library.file(old), chapters: Array(previous.prefix(published)))
        }
        let commentStart = min(published, max(0, job.commentStart ?? (job.commentOnly ? 0 : published)))
        update(job.id) { $0.commentStart = commentStart }
        if job.commentOnly {
            guard limit > 0 else { throw FQError.disabled }
            try await discussions(files, job: job, chapters: Array(previous[commentStart..<published]), limit: limit)
            return
        }
        update(job.id) { $0.status = "读取目录…" }
        var book = try await api.details(job.id)
        if book.category.isEmpty { book.category = job.book.category }
        if book.image == nil { book.cover = job.book.cover }
        let list = try await api.directory(book)
        guard list.count >= published,
            previous.prefix(published).map(\.id) == list.prefix(published).map(\.id)
        else { throw FQError.changed }
        try files.save(list, "directory.json")

        var have = await Task.detached {
            Set(list.indices.filter { files.body(list[$0].id) != nil })
        }.value
        update(job.id) {
            $0.book = book
            $0.done = have.count
            $0.total = list.count
            $0.status = "下载正文"
        }
        let client = api
        let (queue, producer) = AsyncStream<String>.makeStream()
        let comments = Task {
            var failures = 0
            var completed = 0
            var consecutiveFailures = 0
            for await item in queue {
                do {
                    try await files.snapshot(client, book: job.id, chapter: item, limit: limit)
                    completed += 1
                    consecutiveFailures = 0
                } catch {
                    failures += 1
                    consecutiveFailures += 1
                }
                if Task.isCancelled || consecutiveFailures >= 3 { break }
                update(job.id) { $0.commentsDone = completed }
            }
            return failures
        }
        if limit > 0 {
            for chapter in list[commentStart..<published] { producer.yield(chapter.id) }
        }
        let image = Task { await files.cover(book) }
        defer {
            producer.finish()
            comments.cancel()
            image.cancel()
        }
        var contiguous = 0
        var visible = published
        func publish(_ force: Bool = false) async throws {
            while have.contains(contiguous) { contiguous += 1 }
            guard contiguous > visible,
                force || visible == 0 || contiguous == list.count
                    || contiguous - visible >= min(100, max(5, visible / 5))
            else { return }
            try await files.publish(Array(list.prefix(contiguous)), book: book, uuid: job.uuid, repository: library)
            if limit > 0 {
                for chapter in list[visible..<contiguous] { producer.yield(chapter.id) }
            }
            visible = contiguous
            await store.refresh()
        }
        try await publish()
        let remaining = list.indices.filter { !have.contains($0) }
        var failureCount = 0
        try await withThrowingTaskGroup(of: (Int, [String]?).self) { group in
            var pending = remaining.makeIterator()
            func submit(_ index: Int) {
                group.addTask {
                    do {
                        let body = try await Self.chapters.perform {
                            try await client.body(book: job.id, item: list[index].id)
                        }
                        return (index, body)
                    } catch FQError.paid { throw FQError.paid } catch {
                        try Task.checkCancellation()
                        return (index, nil)
                    }
                }
            }
            for _ in 0..<8 { if let i = pending.next() { submit(i) } }
            while let (index, body) = try await group.next() {
                try Task.checkCancellation()
                if let body {
                    try files.save(body, list[index].id + ".json")
                    have.insert(index)
                    failureCount = 0
                    update(job.id) { $0.done = have.count }
                    try await publish()
                } else {
                    failureCount += 1
                }
                if failureCount < 3, let i = pending.next() { submit(i) }
            }
        }
        try await publish(true)
        guard visible == list.count else { throw FQError.incomplete }
        if limit > 0, commentStart < visible {
            update(job.id) {
                $0.status = "保存评论"
                $0.commentOnly = true
            }
            producer.finish()
            let failures = await withTaskCancellationHandler(
                operation: { await comments.value }, onCancel: { comments.cancel() })
            try Task.checkCancellation()
            if failures > 0 { throw FQError.comments }
        }
    }
    private func discussions(_ files: FQFiles, job: FQJob, chapters: [FQChapter], limit: Int) async throws {
        update(job.id) {
            $0.status = "保存评论"
            $0.commentOnly = true
            $0.done = 0
            $0.total = chapters.count
        }
        var failures = 0
        for ch in chapters {
            try Task.checkCancellation()
            do {
                try await files.snapshot(api, book: job.id, chapter: ch.id, limit: limit)
                update(job.id) { $0.done += 1 }
            } catch {
                try Task.checkCancellation()
                failures += 1
                if failures >= 3 { break }
            }
        }
        if failures > 0 { throw FQError.comments }
    }
}
