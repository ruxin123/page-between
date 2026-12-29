import SwiftUI

@MainActor final class FQPreferences: ObservableObject {
    @Published var feed: FQFeed
    let url: URL
    init(root: URL) {
        url = root.appendingPathComponent("fanqie-feed.json")
        feed = (try? JSONDecoder().decode(FQFeed.self, from: Data(contentsOf: url))) ?? FQFeed()
    }
    func save() { try? JSONEncoder().encode(feed).write(to: url, options: .atomic) }
    func feedback(_ book: FQBook, _ action: String) {
        feed.feedback(book, action)
        save()
    }
}

struct FanqieScreen: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: LibraryStore
    @ObservedObject var downloads: FQDownloads
    @StateObject private var prefs: FQPreferences
    private let jobsOnly: Bool
    @State private var showJobs = false
    @State private var reading: MobileBook?
    init(store: LibraryStore, jobsOnly: Bool = false) {
        self.store = store
        downloads = store.downloads
        _prefs = StateObject(wrappedValue: FQPreferences(root: store.repository.root))
        self.jobsOnly = jobsOnly
    }
    var body: some View {
        NavigationStack {
            Group {
                if jobsOnly {
                    FQTasks(store: store, downloads: downloads, reading: $reading)
                } else {
                    FQResults(store: store, prefs: prefs)
                }
            }
            .navigationDestination(for: FQBook.self) { item in
                FQDetails(store: store, downloads: downloads, prefs: prefs, item: item, reading: $reading)
            }
            .navigationDestination(for: FQWriter.self) { writer in
                FQResults(store: store, prefs: prefs, writer: writer)
            }
            .navigationDestination(isPresented: $showJobs) {
                FQTasks(store: store, downloads: downloads, reading: $reading)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    NavigationLink {
                        FQSettings(prefs: prefs)
                    } label: {
                        Label("推荐与评论", systemImage: "slider.horizontal.3")
                    }
                    if !jobsOnly {
                        Button {
                            showJobs = true
                        } label: {
                            Label(
                                "下载",
                                systemImage: downloads.active.isEmpty ? "arrow.down.circle" : "arrow.down.circle.fill")
                        }.accessibilityIdentifier("fanqie.jobs")
                    }
                }
            }
        }
        .fullScreenCover(item: $reading) { ReaderScreen(book: $0, store: store) }
        .tint(MobilePalette.accent)
    }
}
struct FQWriter: Hashable {
    var id: String
    var name: String
}

private struct FQResults: View {
    @ObservedObject var store: LibraryStore
    @ObservedObject var prefs: FQPreferences
    var writer: FQWriter?
    @State private var query = ""
    @State private var submitted = ""
    @State private var board = FQBoard.feed
    @State private var gender = 1
    @State private var category = ""
    @State private var categories: [FQCategory] = []
    @State private var rows: [FQBook] = []
    @State private var author: FQWriter?
    @State private var cursor: Int?
    @State private var loading = false
    @State private var error: Error?
    @State private var generation = UUID()
    @State private var loaded: UUID?
    private var browsing: Bool { writer == nil && submitted.isEmpty }
    private var feed: Bool { browsing && board.personalized }
    private var api: FQAPI { store.fanqie }
    var body: some View {
        Group {
            if let writer {
                results.navigationTitle(writer.name)
            } else {
                results.navigationTitle("番茄小说")
                    .searchable(
                        text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "书名、作者或作品链接"
                    )
                    .onSubmit(of: .search) {
                        submitted = query.trimmingCharacters(in: .whitespacesAndNewlines)
                        reset()
                    }
                    .onChange(of: query) {
                        if query.isEmpty && !submitted.isEmpty {
                            submitted = ""
                            reset()
                        }
                    }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task(id: generation) { await load() }
        .onDisappear { prefs.save() }
    }
    @ViewBuilder private var results: some View {
        List {
            if browsing {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(FQBoard.allCases, id: \.self) { kind in
                            Button {
                                board = kind
                                category = ""
                                categories = []
                                reset()
                            } label: {
                                Text(kind.rawValue).font(.subheadline.weight(.medium))
                                    .foregroundStyle(board == kind ? MobilePalette.paper : MobilePalette.ink)
                                    .padding(.horizontal, 14).frame(height: 38)
                                    .background(
                                        board == kind ? MobilePalette.accent : MobilePalette.field, in: Capsule())
                            }.buttonStyle(.plain)
                        }
                    }
                }.listRowSeparator(.hidden)
                if board == .new || board == .reading {
                    HStack {
                        Picker("频道", selection: $gender) {
                            Text("男频").tag(1)
                            Text("女频").tag(0)
                        }
                        .pickerStyle(.segmented).onChange(of: gender) {
                            category = ""
                            categories = []
                            reset()
                        }
                        if !categories.isEmpty {
                            Picker("题材", selection: $category) {
                                Text("全部题材").tag("")
                                ForEach(categories) { Text($0.name).tag($0.id) }
                            }.pickerStyle(.menu).onChange(of: category) { reset() }
                        }
                    }
                }
            }
            if let author, writer == nil {
                NavigationLink(value: author) {
                    Label(author.name, systemImage: "person.crop.circle")
                    Spacer()
                    Text("查看作品").font(.footnote).foregroundStyle(.secondary)
                }
            }
            ForEach(Array(rows.enumerated()), id: \.element.id) { n, item in
                HStack(spacing: 8) {
                    NavigationLink(value: item) {
                        HStack(spacing: 10) {
                            Text("\(n+1)").monospacedDigit().font(.footnote.bold())
                                .foregroundStyle(n < 3 ? MobilePalette.note : .secondary).frame(minWidth: 18)
                            FQCover(item: item, width: 54)
                            VStack(alignment: .leading, spacing: 5) {
                                Text(item.title).font(.headline).lineLimit(2)
                                Text([item.author, item.category].filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                HStack {
                                    if let rating = Double(item.rating), rating > 0 {
                                        Text("\(rating,specifier:"%.1f") 分").foregroundStyle(MobilePalette.note)
                                    }
                                    if store.books.contains(where: { $0.fanqieID == item.id && $0.deletedAt == nil }) {
                                        Text("已入库")
                                    }
                                }.font(.caption.bold())
                            }
                        }
                    }
                    if feed {
                        Menu {
                            Button("喜欢", systemImage: "heart") { decide(item, "like") }
                            Button("不感兴趣", systemImage: "hand.thumbsdown") { decide(item, "hide") }
                            if !item.category.isEmpty {
                                Button("少看「\(item.category)」", systemImage: "minus.circle") {
                                    prefs.feed.reduced[item.category] = Date().addingTimeInterval(30 * 86400)
                                    decide(item, "hide")
                                }
                            }
                            if !item.author.isEmpty {
                                Button("屏蔽作者", systemImage: "person.slash") {
                                    prefs.feed.blocked.insert(item.author)
                                    prefs.save()
                                    rows.removeAll { $0.author == item.author }
                                }
                            }
                        } label: {
                            Image(systemName: "ellipsis").frame(width: 34, height: 44)
                        }
                        .buttonStyle(.borderless).accessibilityLabel("推荐反馈")
                    }
                }.padding(.vertical, 4)
                    .task(id: item.id) {
                        guard feed else { return }
                        try? await Task.sleep(for: .milliseconds(800))
                        guard !Task.isCancelled, !prefs.feed.seen.contains(item.id) else { return }
                        prefs.feed.seen = Array((prefs.feed.seen + [item.id]).suffix(600))
                    }
            }
            if loading {
                HStack {
                    Spacer()
                    ProgressView()
                    Spacer()
                }
            } else if let error {
                VStack(alignment: .leading, spacing: 10) {
                    Text(error.localizedDescription).foregroundStyle(.secondary)
                    if error as? FQError == .invalidLink {
                        Button("清空搜索") { query = "" }
                    } else {
                        Button(error as? FQError == .exhausted ? "换一批" : "重试") { generation = UUID() }
                    }
                }
            } else if rows.isEmpty && author == nil {
                ContentUnavailableView(feed ? "暂无新推荐" : "未找到作品", systemImage: "books.vertical")
            }
            if !loading && error == nil && (cursor != nil || feed) {
                Button(feed ? "换一批" : "更多作品") {
                    generation = UUID()
                }.frame(maxWidth: .infinity)
            }
        }.listStyle(.plain)
            .refreshable { reset() }
    }
    private func decide(_ book: FQBook, _ action: String) {
        prefs.feedback(book, action)
        rows.removeAll { $0.id == book.id }
    }
    private func reset() {
        cursor = nil
        rows = []
        author = nil
        generation = UUID()
    }
    @MainActor private func load() async {
        guard loaded != generation else { return }
        let request = generation
        loading = true
        error = nil
        defer { if generation == request { loading = false } }
        do {
            let result: FQPage
            if let writer {
                result = try await api.writer(writer.id, name: writer.name, index: cursor ?? 0)
            } else if !submitted.isEmpty {
                result = try await api.search(submitted, offset: cursor ?? 0)
            } else if feed {
                let premium = board == .premium
                let turn = prefs.feed.turn
                let topics = Set(
                    store.books.compactMap(\.fanqieCategory)
                        + prefs.feed.signals.filter { $0.action == "like" }.map(\.book.category))
                let known = Set(prefs.feed.pool.map(\.book.id) + store.books.compactMap(\.fanqieID))
                async let recent = try? api.recent(turn: turn, premium: premium, excluding: known, topics: topics)
                let exclude = Set(rows.map(\.id))
                var chosen = try prefs.feed.draw(library: store.books, premium: premium, excluding: exclude)
                if !chosen.isEmpty { rows = chosen }
                let list = try? await api.board(turn % 2 == 0 ? .popular : .finished, gender: gender, offset: 0)
                try Task.checkCancellation()
                guard generation == request else { return }
                if chosen.isEmpty, let list {
                    prefs.feed.add(list.books)
                    chosen = try prefs.feed.draw(library: store.books, premium: premium, excluding: exclude)
                    if !chosen.isEmpty { rows = chosen }
                }
                let additions = await recent ?? []
                try Task.checkCancellation()
                guard generation == request else { return }
                prefs.feed.turn += 1
                prefs.feed.add((list?.books ?? []) + additions)
                prefs.save()
                if prefs.feed.pool.isEmpty { throw FQError.unavailable }
                if chosen.isEmpty {
                    chosen = try prefs.feed.draw(library: store.books, premium: premium, excluding: exclude)
                    if chosen.isEmpty && !prefs.feed.seen.isEmpty {
                        prefs.feed.seen.removeAll()
                        chosen = try prefs.feed.draw(library: store.books, premium: premium, excluding: exclude)
                    }
                    if !chosen.isEmpty { rows = chosen } else if !rows.isEmpty { error = FQError.exhausted }
                }
                loaded = request
                return
            } else {
                result = try await api.board(board, gender: gender, offset: cursor ?? 0, category: category)
            }
            try Task.checkCancellation()
            guard generation == request else { return }
            if browsing { categories = result.categories }
            if !result.writer.isEmpty && !result.name.isEmpty && writer == nil {
                author = FQWriter(id: result.writer, name: result.name)
            }
            var known = Set(rows.map(\.id))
            rows += result.books.filter { known.insert($0.id).inserted }
            cursor = result.more
            loaded = request
        } catch {
            if !Task.isCancelled, generation == request { self.error = error }
        }
    }
}
private struct FQCover: View {
    let item: FQBook
    let width: CGFloat
    var body: some View {
        AsyncImage(url: item.image) { phase in
            if let image = phase.image {
                image.resizable().scaledToFill()
            } else {
                Image(systemName: "book.closed").foregroundStyle(MobilePalette.accent)
            }
        }.frame(width: width, height: width * 1.38).background(MobilePalette.lake).clipShape(
            RoundedRectangle(cornerRadius: 5))
    }
}

private struct FQDetails: View {
    @ObservedObject var store: LibraryStore
    @ObservedObject var downloads: FQDownloads
    @ObservedObject var prefs: FQPreferences
    let item: FQBook
    @Binding var reading: MobileBook?
    @State private var detail: FQBook?
    @State private var error: String?
    var body: some View {
        let book = detail ?? item
        let existing = store.books.first { $0.fanqieID == item.id }
        let job = downloads.jobs.first { $0.id == item.id }
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top, spacing: 18) {
                    FQCover(item: book.image == nil ? item : book, width: 96)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(book.title).font(.title2.bold())
                        if FQAPI.validWriter(book.writer) {
                            NavigationLink(value: FQWriter(id: book.writer, name: book.author)) {
                                Label(book.author, systemImage: "person")
                            }
                        } else {
                            Text(book.author)
                        }
                        Text(
                            [
                                book.chapters > 0 ? "\(book.chapters) 章" : "",
                                book.words >= 10000
                                    ? "\(book.words / 10000) 万字" : book.words > 0 ? "\(book.words) 字" : "",
                                book.serial.map { $0 ? "连载中" : "已完结" } ?? "",
                            ].filter { !$0.isEmpty }.joined(separator: " · ")
                        )
                        .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                HStack {
                    if let existing, existing.deletedAt == nil {
                        Button("开始阅读") { reading = existing }.buttonStyle(ReaderActionStyle(prominent: true))
                    }
                    if existing?.deletedAt != nil {
                        Button("恢复书籍") { if let existing { Task { await store.remove(existing, deleted: false) } } }
                    } else if downloads.active.contains(item.id) {
                        Button("暂停") { downloads.pause(item.id) }.buttonStyle(ReaderActionStyle())
                    } else {
                        let resume = job != nil && job?.status != "已完成"
                        Button(resume ? "继续下载" : existing == nil ? "下载导入" : "更新章节") {
                            var source = book
                            if source.category.isEmpty { source.category = item.category }
                            downloads.start(source, comments: resume && job?.commentOnly == true)
                        }.buttonStyle(ReaderActionStyle(prominent: existing == nil))
                    }
                }
                if let job { FQProgress(job: job) }
                if let error {
                    Text(error).foregroundStyle(.secondary)
                    Button("重试") { Task { await fetch() } }
                }
                if !book.summary.isEmpty { Text(book.summary).lineSpacing(6).textSelection(.enabled) }
                Text("仅下载免费章节。官网只提供片段时，会向 biek.top 请求对应章节编号的正文。")
                    .font(.footnote).foregroundStyle(.secondary)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
        }.task {
            prefs.feedback(item, "view")
            if detail == nil { await fetch() }
        }
    }
    private func fetch() async {
        error = nil
        do { detail = try await store.fanqie.details(item.id) } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}
private struct FQProgress: View {
    let job: FQJob
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            let saving = job.commentOnly && job.commentsDone != nil
            let done = saving ? (job.commentsDone ?? 0) : job.done
            let total = saving ? max(0, job.total - (job.commentStart ?? 0)) : job.total
            Text(job.status + (total > 0 ? " · \(done) / \(total) 章" : ""))
                .font(.footnote).foregroundStyle(.secondary)
            if total > 0 && done < total { ProgressView(value: Double(done), total: Double(total)) }
        }.accessibilityElement(children: .combine)
    }
}
private struct FQTasks: View {
    @ObservedObject var store: LibraryStore
    @ObservedObject var downloads: FQDownloads
    @Binding var reading: MobileBook?
    var body: some View {
        List {
            ForEach(downloads.jobs) { job in
                VStack(alignment: .leading, spacing: 10) {
                    Text(job.book.title).font(.headline)
                    FQProgress(job: job)
                    HStack {
                        if let book = store.books.first(where: { $0.id == job.uuid && $0.deletedAt == nil }) {
                            Button("开始阅读") { reading = book }
                        }
                        Spacer()
                        if downloads.active.contains(job.id) {
                            Button("暂停") { downloads.pause(job.id) }
                        } else {
                            if job.status != "已完成" {
                                Button("继续下载") { downloads.start(job.book, comments: job.commentOnly) }
                            }
                            Button("移除记录") { downloads.clear(job.id) }.foregroundStyle(.secondary)
                        }
                    }.buttonStyle(.borderless)
                }.padding(.vertical, 6)
            }
        }.navigationTitle("下载").overlay {
            if downloads.jobs.isEmpty { ContentUnavailableView("暂无下载", systemImage: "arrow.down.circle") }
        }
    }
}
struct FQCommentOptions: View {
    @AppStorage("fq.download") private var download = 20
    @AppStorage("fq.display") private var display = 20
    @AppStorage("fq.count") private var count = true
    var body: some View {
        Section("番茄离线评论") {
            Toggle("显示段评数量", isOn: $count)
            Stepper("每段显示 \(display) 条", value: $display, in: 1...100)
            Stepper(download == 0 ? "不下载评论" : "每段下载 \(download) 条", value: $download, in: 0...100)
        }
    }
}
private struct FQSettings: View {
    @ObservedObject var prefs: FQPreferences
    var body: some View {
        Form {
            FQCommentOptions()
            ForEach(["like", "hide"], id: \.self) { action in
                let signals = prefs.feed.signals.filter { $0.action == action }
                if !signals.isEmpty {
                    Section(action == "like" ? "喜欢" : "不感兴趣") {
                        ForEach(signals, id: \.book.id) { signal in
                            HStack {
                                NavigationLink(signal.book.title, value: signal.book)
                                Button("撤销") { prefs.feedback(signal.book, "") }.buttonStyle(.borderless)
                            }
                        }
                    }
                }
            }
            if !prefs.feed.blocked.isEmpty {
                Section("已屏蔽作者") {
                    ForEach(prefs.feed.blocked.sorted(), id: \.self) { name in
                        Button("解除屏蔽 · " + name) {
                            prefs.feed.blocked.remove(name)
                            prefs.save()
                        }
                    }
                }
            }
            if !prefs.feed.reduced.isEmpty {
                Section("减少推荐") {
                    ForEach(prefs.feed.reduced.keys.sorted(), id: \.self) { category in
                        Button("恢复 · " + category) {
                            prefs.feed.reduced[category] = nil
                            prefs.save()
                        }
                    }
                }
            }
        }.readerFormCanvas().navigationTitle("推荐与评论")
    }
}
