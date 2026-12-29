import SwiftUI
import ReadiumShared
import ReadiumStreamer
import ReadiumZIPFoundation

@MainActor final class LibraryStore: ObservableObject {
    @Published var books: [MobileBook] = []
    @Published var error: String?
    @Published var importing = false
    @Published var importDraft: ImportDraft?
    @Published var incomingTransfer: URL?
    #if DEBUG
    let fanqie = FanqieUITest.enabled ? FanqieUITest.source : FQAPI.shared
    #else
    let fanqie = FQAPI.shared
    #endif
    lazy var downloads = FQDownloads(self,api:fanqie)
    let repository: LibraryRepository
    let preparation: PDFPreparationStore
    private let retriever: AssetRetriever
    private let opener: PublicationOpener
    private var importTask: Task<Void, Never>?

    init() throws {
        var root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("PageBetween", isDirectory: true)
        #if DEBUG
        if FanqieUITest.enabled { root = FileManager.default.temporaryDirectory.appendingPathComponent("fanqie-"+FanqieUITest.id) }
        #endif
        repository = try LibraryRepository(root: root)
        preparation = PDFPreparationStore(repository: repository)
        let http = DefaultHTTPClient()
        retriever = AssetRetriever(httpClient: http)
        opener = PublicationOpener(parser: DefaultPublicationParser(httpClient: http, assetRetriever: retriever, pdfFactory: DefaultPDFDocumentFactory()))
    }

    func refresh() async { books = await repository.books(includingDeleted: true) }

    func open(_ book: MobileBook) async throws -> Publication {
        var current = book
        if book.fanqieID != nil, let latest = await repository.books().first(where: { $0.id == book.id }) { current = latest }
        let url = try await repository.file(current)
        let asset = try await retriever.retrieve(url: url.anyURL.absoluteURL!).get()
        return try await opener.open(asset: asset, allowUserInteraction: false).get()
    }

    func reviewImport(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        if let importDraft { importDraft.items += urls.map(BookImport.init) }
        else { importDraft = ImportDraft(urls) }
    }
    func importFiles(_ urls: [URL]) async { await importBooks(urls.map(BookImport.init)) }
    func importBooks(_ choices: [BookImport]) async {
        guard !choices.isEmpty else { return }
        let previous = importTask
        let task = Task {
            await previous?.value
            await processImports(choices)
        }
        importTask = task
        await task.value
    }

    private func processImports(_ choices: [BookImport]) async {
        importing = true
        defer { importing = false }
        for choice in choices {
            let url = choice.url
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let previousIDs = Set(await repository.books(includingDeleted: true).map(\.id))
            var newImport: UUID?
            do {
                if ["epub", "cbz"].contains(url.pathExtension.lowercased()) { try await Self.checkArchive(url) }
                var book = try await repository.importFile(url, parseEnabled: choice.parseEnabled)
                if !previousIDs.contains(book.id) { newImport = book.id }
                if ["txt", "fb2"].contains(book.format), book.readingFile == book.originalName {
                    let original = try await repository.file(book, name: book.originalName)
                    let destination = try await repository.file(book, name: "reading.epub")
                    let title = book.title
                    let parse = book.shouldPrepare
                    let format = book.format
                    try await Task.detached(priority: .userInitiated) {
                        if format == "fb2" {
                            guard (try original.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) <= 50 * 1024 * 1024 else { throw LibraryFailure.tooLarge }
                            try await TextEPUB.create(content: FB2Parser.parse(Data(contentsOf: original), fallbackTitle: title), destination: destination)
                        } else { try await TextEPUB.create(original: original, title: title, destination: destination, parseEnabled: parse) }
                    }.value
                    book.readingFile = "reading.epub"
                }
                let publication = try await open(book)
                let cover = try await repository.file(book, name: "cover.jpg")
                if !FileManager.default.fileExists(atPath: cover.path), case .success(let image) = await publication.coverFitting(maxSize: CGSize(width: 480, height: 680)), let data = image?.jpegData(compressionQuality: 0.82) {
                    try? data.write(to: cover, options: .atomic)
                }
                let author = publication.metadata.authors.map(\.name).joined(separator: "、")
                try await repository.updateMetadata(book.id, title: publication.metadata.title,
                    author: author.isEmpty ? nil : author, readingFile: book.readingFile)
                if book.format == "epub", book.fanqieID == nil,
                   let source = FQAPI.source(identifier: publication.metadata.identifier, paths: publication.readingOrder.map(\.href)) {
                    let files = FQFiles(repository.root, book.id)
                    let list = source.items.map { FQChapter(id:$0,title:"") }
                    if (try? files.save(list, "directory.json")) != nil {
                        try? await repository.linkNovel(book.id, source:source.id, count:list.count)
                    }
                }
            } catch {
                let failure = error.localizedDescription
                if let newImport { try? await repository.discardFailedImport(newImport) }
                self.error = url.lastPathComponent + "：" + failure
            }
        }
        await refresh()
    }

    func coverURL(_ book: MobileBook) -> URL { repository.root.appendingPathComponent("books/" + book.id.uuidString + "/cover.jpg") }

    private static func checkArchive(_ url: URL) async throws {
        let archive = try await Archive(url: url, accessMode: .read)
        var total: UInt64 = 0, count = 0
        for entry in try await archive.entries() {
            total += UInt64(entry.uncompressedSize); count += 1
            guard count <= 15000, total <= 600 * 1024 * 1024, entry.uncompressedSize <= 64 * 1024 * 1024,
                  !entry.path.hasPrefix("/"), !entry.path.contains("\\"), !entry.path.split(separator: "/").contains(".."), entry.type != .symlink else { throw LibraryFailure.invalidFile }
        }
    }

    func setPinned(_ id: UUID, enabled: Bool) async {
        do { try await repository.setPinned(id, enabled: enabled); await refresh() }
        catch { self.error = error.localizedDescription }
    }

    func remove(_ book: MobileBook, deleted: Bool) async {
        if deleted, let source = book.fanqieID { downloads.pause(source) }
        do { try await repository.markDeleted(book.id, deleted: deleted); await refresh() }
        catch { self.error = error.localizedDescription }
    }
}
