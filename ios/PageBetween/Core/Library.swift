import Foundation
import CryptoKit

public struct ReadingBookmark: Codable, Identifiable, Equatable, Sendable {
    public var id: UUID = UUID()
    public var title: String
    public var locator: String
    public var createdAt: Date = Date()
    public init(title: String, locator: String) { self.title = title; self.locator = locator }
}

public struct MobileBook: Codable, Identifiable, Equatable, Sendable {
    public var id: UUID
    public var title: String
    public var author: String
    public var format: String
    public var sourceHash: String
    public var originalName: String
    public var readingFile: String
    public var importedAt: Date
    public var lastOpened: Date?
    public var locator: String?
    public var progress: Double = 0
    public var chapter: String = ""
    public var pinned: Bool = false
    public var deletedAt: Date?
    public var bookmarks: [ReadingBookmark] = []
    public var appearance: ReadingAppearance?
    public var excerpts: [SavedExcerpt]?
    public var transferredPosition: TransferPosition?
    public var transferredAppearance: TransferAppearance?
    public var parseEnabled: Bool?
    public var fanqieID: String?
    public var fanqieCategory: String?
    public var fanqieCount: Int?
    public var shouldPrepare: Bool { parseEnabled ?? ["pdf", "txt"].contains(format) }
}

public struct MobileCatalog: Codable, Sendable {
    public var schema = 1
    public var books: [MobileBook] = []
    public init() {}
}

public enum LibraryFailure: LocalizedError {
    case invalidFile, unsupported, tooLarge, missingBook, invalidPath
    public var errorDescription: String? {
        switch self {
        case .invalidFile: return "文件无法读取，请重新选择。"
        case .unsupported: return "暂不支持这种文件格式。"
        case .tooLarge: return "文件超过 300 MB，请先缩小文件。"
        case .missingBook: return "找不到这本书。"
        case .invalidPath: return "书籍资源路径无效。"
        }
    }
}

public actor LibraryRepository {
    public let root: URL
    private var catalog: MobileCatalog
    private let manager = FileManager.default

    public init(root: URL) throws {
        self.root = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("library.json")
        if FileManager.default.fileExists(atPath: url.path) {
            // A corrupt catalog is reported, never silently replaced with an empty library.
            catalog = try JSONDecoder().decode(MobileCatalog.self, from: Data(contentsOf: url))
        } else { catalog = MobileCatalog() }
    }

    public func books(includingDeleted: Bool = false) -> [MobileBook] {
        catalog.books.filter { includingDeleted || $0.deletedAt == nil }
    }

    public func file(_ book: MobileBook, name: String? = nil) throws -> URL {
        let folder = root.appendingPathComponent("books/" + book.id.uuidString, isDirectory: true)
        let path = folder.appendingPathComponent(name ?? book.readingFile).standardizedFileURL
        guard path.path.hasPrefix(folder.path + "/"), !path.lastPathComponent.isEmpty else { throw LibraryFailure.invalidPath }
        return path
    }

    public func importFile(_ source: URL, parseEnabled: Bool? = nil) throws -> MobileBook {
        let format = source.pathExtension.lowercased()
        guard ["epub", "pdf", "txt", "cbz", "fb2"].contains(format) else { throw LibraryFailure.unsupported }
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, let size = values.fileSize, size > 0 else { throw LibraryFailure.invalidFile }
        guard size <= 300 * 1024 * 1024 else { throw LibraryFailure.tooLarge }
        let stream = try FileHandle(forReadingFrom: source)
        defer { try? stream.close() }
        var hash = SHA256()
        while let part = try stream.read(upToCount: 1024 * 1024), !part.isEmpty { hash.update(data: part) }
        let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
        if var existing = catalog.books.first(where: { $0.sourceHash == digest }) {
            if existing.deletedAt != nil { existing.deletedAt = nil; try replace(existing) }
            return existing
        }
        let id = UUID(), folder = root.appendingPathComponent("books/" + id.uuidString, isDirectory: true)
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        do {
            let name = "original." + format
            try manager.copyItem(at: source, to: folder.appendingPathComponent(name))
            let book = MobileBook(id: id, title: source.deletingPathExtension().lastPathComponent, author: "", format: format, sourceHash: digest, originalName: name, readingFile: name, importedAt: Date(), parseEnabled: parseEnabled ?? ["pdf", "txt"].contains(format))
            var next = catalog; next.books.append(book)
            try persist(next)
            return book
        } catch { try? manager.removeItem(at: folder); throw error }
    }

    // Publish a new, contiguous EPUB snapshot without replacing bookmarks or locators.
    func publishNovel(_ url: URL, id: UUID, source: FQBook, count: Int) throws {
        let old = catalog.books.first { $0.id == id }
        guard FQAPI.valid(source.id), count > 0, old == nil || old?.fanqieID == source.id,
              old?.deletedAt == nil, count > (old?.fanqieCount ?? 0) else { throw LibraryFailure.invalidFile }
        let hash = try TransferManifest.hash(url)
        let name = "novel-\(count).epub"
        var book = old ?? MobileBook(id:id, title:source.title, author:source.author, format:"epub",
            sourceHash:hash, originalName:name, readingFile:name, importedAt:Date(), parseEnabled:false)
        let target = try file(book,name:name)
        try manager.createDirectory(at:target.deletingLastPathComponent(),withIntermediateDirectories:true)
        if manager.fileExists(atPath:target.path) { try manager.removeItem(at:target) }
        try manager.moveItem(at:url,to:target)
        book.originalName = name
        book.readingFile = name
        book.sourceHash = hash
        book.fanqieID = source.id
        book.fanqieCategory = source.category
        book.fanqieCount = count
        if let n = old?.fanqieCount { book.progress *= Double(n) / Double(count) }
        do {
            if old != nil { try replace(book) }
            else { var next = catalog; next.books.append(book); try persist(next) }
        } catch { try? manager.removeItem(at:target); throw error }
        if let old, old.originalName.hasPrefix("novel-") { try? manager.removeItem(at:file(old)) }
    }

    func linkNovel(_ id: UUID, source: String, count: Int) throws {
        guard var book = catalog.books.first(where: { $0.id == id }), book.format == "epub",
              book.fanqieID == nil, FQAPI.valid(source), count > 0,
              !catalog.books.contains(where: { $0.fanqieID == source }) else { return }
        book.fanqieID = source
        book.fanqieCount = count
        try replace(book)
    }

    public func updateMetadata(_ id: UUID, title: String?, author: String?, readingFile: String? = nil) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        if let title { book.title = title }
        if let author { book.author = author }
        if let readingFile {
            _ = try file(book, name: readingFile)
            book.readingFile = readingFile
        }
        try replace(book)
    }

    public func setPinned(_ id: UUID, enabled: Bool) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        book.pinned = enabled
        try replace(book)
    }

    private func replace(_ book: MobileBook) throws {
        guard let index = catalog.books.firstIndex(where: { $0.id == book.id }) else { throw LibraryFailure.missingBook }
        var next = catalog; next.books[index] = book
        try persist(next)
    }

    public func markDeleted(_ id: UUID, deleted: Bool) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        book.deletedAt = deleted ? Date() : nil
        try replace(book)
    }
    public func setParsing(_ id: UUID, enabled: Bool) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        book.parseEnabled = enabled
        try replace(book)
    }

    public func saveAppearance(_ id: UUID, value: ReadingAppearance?) throws {
        guard value?.isValid != false else { throw LibraryFailure.invalidFile }
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        book.appearance = value
        if let value, let old = book.transferredAppearance {
            book.transferredAppearance = TransferAppearance(fontScale: value.fontScale, lineHeight: value.lineHeight, pageMargins: value.pageMargins, fontFamily: value.fontFamily, theme: value.theme, scroll: value.scroll, desktop: old.desktop)
        } else if value == nil { book.transferredAppearance = nil }
        try replace(book)
    }

    public func saveExcerpt(_ id: UUID, excerpt: SavedExcerpt) throws {
        guard excerpt.isValid else { throw LibraryFailure.invalidFile }
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        var items = book.excerpts ?? []
        if let index = items.firstIndex(where: { $0.id == excerpt.id }) { items[index] = excerpt }
        else {
            guard items.count < 10000 else { throw LibraryFailure.tooLarge }
            items.insert(excerpt, at: 0)
        }
        book.excerpts = items
        try replace(book)
    }

    public func saveLocation(_ id: UUID, locator: String, progress: Double, chapter: String, chapterCount: Int? = nil) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        var progress = progress
        if let count = chapterCount, let actual = book.fanqieCount, count > 0, actual > count {
            progress *= Double(count) / Double(actual)
        }
        book.locator = locator; book.progress = progress.isFinite ? min(1, max(0, progress)) : 0
        book.chapter = chapter; book.lastOpened = Date(); book.transferredPosition = nil
        try replace(book)
    }

    public func toggleBookmark(_ id: UUID, title: String, locator: String) throws {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        if let index = book.bookmarks.firstIndex(where: { $0.locator == locator }) { book.bookmarks.remove(at: index) }
        else { book.bookmarks.append(ReadingBookmark(title: title, locator: locator)) }
        try replace(book)
    }

    public func discardFailedImport(_ id: UUID) throws {
        guard let book = catalog.books.first(where: { $0.id == id }), book.lastOpened == nil, book.bookmarks.isEmpty, book.locator == nil else { throw LibraryFailure.invalidFile }
        let folder = root.appendingPathComponent("books/" + id.uuidString, isDirectory: true)
        guard !manager.fileExists(atPath: folder.appendingPathComponent("conversations").path) else { throw LibraryFailure.invalidFile }
        var next = catalog; next.books.removeAll { $0.id == id }
        try persist(next)
        try manager.removeItem(at: folder)
    }

    public func mergeReadingRecords(_ id: UUID, incoming: ImportedReadingRecords) throws -> Int {
        guard var book = catalog.books.first(where: { $0.id == id }) else { throw LibraryFailure.missingBook }
        guard incoming.excerpts.allSatisfy(\.isValid), incoming.conversations.allSatisfy({ $0.book == id && $0.isValid }), incoming.appearance?.isValid != false else { throw LibraryFailure.invalidFile }
        var excerpts = book.excerpts ?? [], excerptIDs = Set(excerpts.map(\.id))
        let added = incoming.excerpts.filter { excerptIDs.insert($0.id).inserted }
        var marks = Set(book.bookmarks.map(\.id))
        let bookmarks = incoming.bookmarks.filter { marks.insert($0.id).inserted }
        guard excerpts.count + added.count <= 10000, book.bookmarks.count + bookmarks.count <= 10000 else { throw LibraryFailure.tooLarge }
        excerpts += added
        book.excerpts = excerpts.isEmpty ? nil : excerpts
        book.bookmarks += bookmarks
        if book.appearance == nil, let appearance = incoming.appearance {
            book.appearance = appearance
            book.transferredAppearance = incoming.portableAppearance
        }
        if book.locator == nil, let position = incoming.position {
            try position.validate()
            book.transferredPosition = position
            book.locator = incoming.locator
            book.progress = position.progress
        }
        let directory = try file(book, name: "conversations")
        let conversations = incoming.conversations.filter { !manager.fileExists(atPath: directory.appendingPathComponent($0.id.uuidString + ".json").path) }
        let required = Set(added.flatMap { $0.attachments ?? [] }.map(\.file) + conversations.flatMap { $0.sourceAttachments ?? [] }.map(\.file))
        var inserted: [URL] = []
        var count = added.count + bookmarks.count
        do {
            for path in required {
                let attachment = SourceAttachment(file: path)
                guard attachment.isValid else { throw LibraryFailure.invalidPath }
                let target = try file(book, name: path)
                if !manager.fileExists(atPath: target.path) {
                    try manager.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                    guard let source = incoming.attachments[path] else { throw LibraryFailure.invalidFile }
                    inserted.append(target); try manager.copyItem(at: source, to: target)
                }
                _ = try self.attachment(book, item: attachment)
            }
            for conversation in conversations {
                let target = directory.appendingPathComponent(conversation.id.uuidString + ".json")
                if manager.fileExists(atPath: target.path) { continue }
                try manager.createDirectory(at: directory, withIntermediateDirectories: true)
                try JSONEncoder().encode(conversation).write(to: target, options: .atomic)
                inserted.append(target); count += 1
            }
            try replace(book)
        } catch {
            for target in inserted { try? manager.removeItem(at: target) }
            throw error
        }
        return count
    }

    public func backupSnapshot(to staging: URL) throws -> MobileBackupManifest {
        try manager.createDirectory(at: staging, withIntermediateDirectories: true)
        try JSONEncoder().encode(catalog).write(to: staging.appendingPathComponent("library.json"), options: .atomic)
        var paths = ["library.json"]
        var total = 0
        for book in catalog.books {
            let folder = root.appendingPathComponent("books/" + book.id.uuidString)
            guard try folder.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true,
                  let entries = manager.enumerator(at: folder.resolvingSymlinksInPath(), includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .isDirectoryKey, .fileSizeKey], options: [.skipsHiddenFiles]) else { throw LibraryFailure.invalidFile }
            for case let file as URL in entries {
                let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .isDirectoryKey, .fileSizeKey])
                guard info.isSymbolicLink != true else { throw LibraryFailure.invalidPath }
                if info.isDirectory == true { continue }
                guard let base = file.path.range(of: folder.path + "/") else { throw LibraryFailure.invalidPath }
                let path = "books/" + book.id.uuidString + "/" + file.path[base.upperBound...]
                guard info.isRegularFile == true, MobileBackupManifest.validPath(path), let size = info.fileSize, size <= 300 * 1024 * 1024 else { throw LibraryFailure.invalidFile }
                total += size
                guard total <= MobileBackupManifest.maxTotal, paths.count < 100000 else { throw LibraryFailure.tooLarge }
                let target = staging.appendingPathComponent(path)
                try manager.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try manager.copyItem(at: file, to: target)
                paths.append(path)
            }
        }
        let manifest = try MobileBackupManifest(files: paths.sorted().map { path in
            let file = staging.appendingPathComponent(path)
            return MobileBackupFile(path: path, size: try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0, sha256: try TransferManifest.hash(file))
        })
        _ = try manifest.catalog(at: staging)
        return manifest
    }

    public func restoreBackup(_ manifest: MobileBackupManifest, from staging: URL) throws {
        let next = try manifest.catalog(at: staging)
        let previous = root.appendingPathComponent(".restore-" + UUID().uuidString)
        let books = root.appendingPathComponent("books")
        let incoming = staging.appendingPathComponent("books")
        if !manager.fileExists(atPath: incoming.path) { try manager.createDirectory(at: incoming, withIntermediateDirectories: true) }
        let hadBooks = manager.fileExists(atPath: books.path)
        if hadBooks { try manager.moveItem(at: books, to: previous) }
        do {
            try manager.moveItem(at: incoming, to: books)
            try persist(next)
        } catch {
            try? manager.removeItem(at: books)
            if hadBooks { try? manager.moveItem(at: previous, to: books) }
            throw error
        }
        try? manager.removeItem(at: previous)
    }

    private func persist(_ next: MobileCatalog) throws {
        let data = try JSONEncoder().encode(next)
        try data.write(to: root.appendingPathComponent("library.json"), options: .atomic)
        catalog = next
    }
}

public struct ImportedReadingRecords: Sendable {
    public var bookmarks: [ReadingBookmark] = []
    public var excerpts: [SavedExcerpt] = []
    public var conversations: [MobileConversation] = []
    public var appearance: ReadingAppearance?
    public var portableAppearance: TransferAppearance?
    public var position: TransferPosition?
    public var locator: String?
    public var attachments: [String: URL] = [:]
    public init() {}
}
