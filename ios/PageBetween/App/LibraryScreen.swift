import SwiftUI
import UniformTypeIdentifiers

enum MobilePalette {
    static let paper = Color(UIColor { trait in trait.userInterfaceStyle == .dark ? UIColor(red: 0.078, green: 0.118, blue: 0.098, alpha: 1) : UIColor(red: 1, green: 0.988, blue: 0.961, alpha: 1) })
    static let ink = Color(red: 0.145, green: 0.157, blue: 0.141)
    static let accent = Color(UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0.66, green: 0.78, blue: 0.67, alpha: 1)
            : UIColor(red: 0.24, green: 0.36, blue: 0.29, alpha: 1)
    })
    static let canvas = Color(UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0.055, green: 0.082, blue: 0.071, alpha: 1)
            : UIColor(red: 0.965, green: 0.961, blue: 0.941, alpha: 1)
    })
    static let field = Color(UIColor { trait in
        trait.userInterfaceStyle == .dark
            ? UIColor(red: 0.12, green: 0.17, blue: 0.14, alpha: 1)
            : UIColor(red: 0.941, green: 0.937, blue: 0.918, alpha: 1)
    })
    static let controlRadius: CGFloat = 8
    static let note = Color(red: 0.67, green: 0.52, blue: 0.37)
}

extension View {
    func readerFormCanvas() -> some View {
        scrollContentBackground(.hidden)
            .background(MobilePalette.canvas.ignoresSafeArea())
            .tint(MobilePalette.accent)
    }

    func readerFormControl(focused: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: MobilePalette.controlRadius)
        return padding(.horizontal, 12)
            .padding(.vertical, 5)
            .frame(minHeight: 44)
            .background(MobilePalette.field, in: shape)
            .overlay(shape.strokeBorder(focused ? MobilePalette.accent : Color.primary.opacity(0.14)))
    }
}

struct ReaderFormPicker<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let options: [(Value, String)]

    init(_ title: String, selection: Binding<Value>, options: [(Value, String)]) {
        self.title = title
        _selection = selection
        self.options = options
    }

    var body: some View {
        let value = options.first { $0.0 == selection }?.1 ?? ""
        LabeledContent {
            Menu {
                Picker(title, selection: $selection) {
                    ForEach(options.indices, id: \.self) { index in
                        Text(options[index].1).tag(options[index].0)
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    Text(value).lineLimit(1)
                    Image(systemName: "chevron.down").font(.caption).foregroundStyle(.secondary)
                }
                .font(.subheadline)
                .foregroundStyle(.primary)
                .readerFormControl()
            }
            .menuIndicator(.hidden)
            .accessibilityLabel(title)
            .accessibilityValue(value)
        } label: {
            Text(title)
        }
    }
}

struct LibraryScreen: View {
    @Environment(\.scenePhase) private var phase
    @ObservedObject var store: LibraryStore
    @State private var search = ""
    @State private var importing = false
    @State private var settings = false
    @State private var backup = false
    @State private var transfer = false
    @State private var transferURL: URL?
    @State private var removed = false
    @State private var selected: MobileBook?
    @State private var deleting: MobileBook?
    @State private var pinnedOnly = false
    @State private var processing: MobileBook?
    private var books: [MobileBook] {
        store.books.filter { ($0.deletedAt != nil) == removed && (!pinnedOnly || $0.pinned) && (search.isEmpty || ($0.title + $0.author).localizedCaseInsensitiveContains(search)) }.sorted { ($0.lastOpened ?? $0.importedAt) > ($1.lastOpened ?? $1.importedAt) }
    }
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if !removed, let recent = books.first(where: { $0.progress > 0 }) {
                        Button { selected = recent } label: {
                            HStack(spacing: 16) {
                                Image(systemName: "book.pages").font(.system(size: 32)).frame(width: 56)
                                VStack(alignment: .leading, spacing: 8) { Text("继续阅读").font(.caption); Text(recent.title).font(.headline).lineLimit(2); Text(recent.chapter).font(.caption).lineLimit(1) }
                                Spacer(); Image(systemName: "arrow.right")
                            }.padding(20).background(MobilePalette.accent.opacity(0.09), in: RoundedRectangle(cornerRadius: 18))
                        }.buttonStyle(.plain)
                    }
                    if !removed { HStack { Spacer(); Toggle("常读", isOn: $pinnedOnly).toggleStyle(.button).font(.caption) } }
                    if books.isEmpty {
                        VStack(spacing: 16) {
                            ContentUnavailableView(removed ? "暂无已删除书籍" : pinnedOnly ? "暂无常读书籍" : search.isEmpty ? "暂无书籍" : "未找到书籍", systemImage: "books.vertical")
                            if search.isEmpty && !removed && !pinnedOnly { Button("导入书籍") { importing = true }.buttonStyle(.borderedProminent) }
                        }.padding(.vertical, 32)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 132), spacing: 20)], alignment: .leading, spacing: 28) {
                            ForEach(books) { book in
                                Button { if removed { Task { await store.remove(book, deleted: false) } } else { selected = book } } label: {
                                    VStack(alignment: .leading, spacing: 10) {
                                        MobileBookCover(book: book, url: store.coverURL(book))
                                        Text(book.title).font(.subheadline.weight(.medium)).lineLimit(2)
                                        HStack { Text(book.progress > 0 ? "\(Int(book.progress * 100))%" : book.format.uppercased()); Spacer(); if book.pinned { Image(systemName: "star.fill") } }.font(.caption).foregroundStyle(.secondary)
                                    }
                                }.buttonStyle(.plain).contextMenu {
                                    if removed { Button("恢复", systemImage: "arrow.uturn.backward") { Task { await store.remove(book, deleted: false) } } }
                                    else {
                                        if book.format == "pdf" { Button("文档处理", systemImage: "doc.badge.gearshape") { processing = book } }
                                        Button(book.pinned ? "移出常读" : "加入常读", systemImage: "star") { Task { await store.setPinned(book.id, enabled: !book.pinned) } }
                                        Button("删除书籍", systemImage: "trash", role: .destructive) { deleting = book }
                                    }
                                }
                            }
                        }
                    }
                }.padding(24)
            }
            .background(MobilePalette.paper)
            .navigationTitle(removed ? "最近删除" : "页间")
            .searchable(text: $search, prompt: "书名、作者")
            .toolbar { ToolbarItemGroup(placement: .topBarTrailing) {
                if store.importing { ProgressView() }
                else { Button("导入", systemImage: "plus") { importing = true } }
                Menu { Button("书库备份", systemImage: "externaldrive") { backup = true }; Button("设备迁移", systemImage: "arrow.left.arrow.right") { transferURL = nil; transfer = true }; Button(removed ? "返回书库" : "最近删除", systemImage: "trash") { removed.toggle(); pinnedOnly = false; search = "" }; Button("设置", systemImage: "gearshape") { settings = true } } label: { Image(systemName: "ellipsis.circle") }.accessibilityIdentifier("library.more")
            } }
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "epub")!, .pdf, .plainText, UTType(filenameExtension: "cbz") ?? .zip, UTType("local.pagebetween.fb2") ?? .xml], allowsMultipleSelection: true) { result in
                switch result { case .success(let urls): store.reviewImport(urls); case .failure(let error): store.error = error.localizedDescription }
            }
            .sheet(item: $store.importDraft) { draft in ImportScreen(draft: draft) { choices in Task { await store.importBooks(choices) } } }
            .fullScreenCover(item: $selected) { book in ReaderScreen(book: book, store: store) }
            .sheet(isPresented: $backup) { MobileBackupScreen(store: store) }
            .sheet(isPresented: $transfer) { TransferScreen(store: store, incoming: transferURL) }
            .sheet(isPresented: $settings) { MobileSettingsScreen() }
            .sheet(item: $processing) { DocumentPreparationScreen(book: $0, store: store) }
            .confirmationDialog("删除书籍？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })) {
                Button("删除书籍", role: .destructive) { if let book = deleting { Task { await store.remove(book, deleted: true) } }; deleting = nil }
            }
            .alert("操作未完成", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) { Button("好") { store.error = nil } } message: { Text(store.error ?? "") }
            .task { await store.refresh(); await MobileBackupArchive.automatic(store) }
            .onOpenURL { url in if url.pathExtension.lowercased() == "pbtransfer" { store.incomingTransfer = url } else { store.reviewImport([url]) } }
            .onChange(of: store.incomingTransfer) { if let url = store.incomingTransfer { if transfer { store.error = "请先关闭当前迁移窗口，再打开新的迁移包。"; store.incomingTransfer = nil; return }; transferURL = url; transfer = true; store.incomingTransfer = nil } }
            .onChange(of: phase) { if phase != .active { store.preparation.pauseAll() } else if selected == nil { Task { await MobileBackupArchive.automatic(store) } } }
        }.tint(MobilePalette.accent)
    }
}

private struct MobileBookCover: View {
    let book: MobileBook
    let url: URL
    @State private var image: UIImage?
    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill().frame(width: geometry.size.width, height: geometry.size.height).clipped()
                } else {
                    VStack(alignment: .leading) {
                        Text(book.format.uppercased()).font(.caption2.monospaced())
                        Spacer()
                        Text(book.title).font(.system(.title3, design: .serif).weight(.medium)).lineLimit(4)
                        Spacer()
                        Text(book.author.isEmpty ? "页间" : book.author).font(.caption2).lineLimit(1)
                    }.padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                }
                LinearGradient(colors: [.white.opacity(0.12), .black.opacity(0.08), .clear], startPoint: .leading, endPoint: .trailing).frame(width: 12)
            }.foregroundStyle(.white.opacity(0.92)).background(book.format == "pdf" ? Color(red: 0.32, green: 0.41, blue: 0.49) : MobilePalette.accent)
        }
        .aspectRatio(0.72, contentMode: .fit)
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 3, bottomLeadingRadius: 3, bottomTrailingRadius: 10, topTrailingRadius: 10))
        .accessibilityHidden(true)
        .task(id: url) { image = await Task.detached(priority: .utility) { UIImage(contentsOfFile: url.path) }.value }
    }
}
