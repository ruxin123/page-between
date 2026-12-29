import SwiftUI
import UniformTypeIdentifiers

enum MobilePalette {
    static let brand = 0x2354A7
    static let nightPaper = 0x1C1E1C
    static let nightInk = 0xC8C6BE
    static let paper = adaptive(light: 0xFFFCF5, dark: nightPaper)
    static let ink = adaptive(light: 0x182A48, dark: nightInk)
    static let accent = adaptive(light: brand, dark: 0xA4C5FF)
    static let canvas = adaptive(light: 0xF1F5FC, dark: 0x191E27)
    static let field = adaptive(light: 0xEFF3FA, dark: 0x303F59)
    static let surface = adaptive(light: 0xFFFFFF, dark: 0x242D3B)
    static let lake = adaptive(light: 0xE5EEFB, dark: 0x1B2C44)
    static let controlRadius: CGFloat = 10
    static let rowHeight: CGFloat = 44
    static let note = Color(red: 0.67, green: 0.52, blue: 0.37)

    static func uiColor(_ rgb: Int) -> UIColor {
        UIColor(red: CGFloat((rgb >> 16) & 255) / 255,
                green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    private static func adaptive(light: Int, dark: Int) -> Color {
        Color(UIColor { trait in uiColor(trait.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension View {
    func readerFormCanvas() -> some View {
        scrollContentBackground(.hidden)
            .background(MobilePalette.canvas.ignoresSafeArea())
            .tint(MobilePalette.accent)
            .toggleStyle(.switch)
            .environment(\.defaultMinListRowHeight, 48)
    }

    func readerFormControl(focused: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: MobilePalette.controlRadius)
        return textFieldStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .frame(minHeight: MobilePalette.rowHeight)
            .background(focused ? MobilePalette.surface : MobilePalette.field, in: shape)
            .overlay(shape.strokeBorder(focused ? MobilePalette.accent : Color.primary.opacity(0.14)))
    }
}

struct ReaderActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    var prominent = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: MobilePalette.controlRadius)
        configuration.label
            .font(.subheadline.weight(.medium))
            .foregroundStyle(prominent ? MobilePalette.paper : MobilePalette.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: MobilePalette.rowHeight)
            .background(prominent ? MobilePalette.accent : MobilePalette.surface, in: shape)
            .overlay(shape.strokeBorder(Color.primary.opacity(prominent ? 0 : 0.14)))
            .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.45)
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
                .foregroundStyle(MobilePalette.ink)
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
    private enum Discovery: Int, Identifiable {
        case browse, downloads
        var id: Int { rawValue }
    }
    @State private var discover: Discovery?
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
                    if !removed, search.isEmpty, let recent = books.first(where: { $0.progress > 0 }) {
                        Button { selected = recent } label: { ReadingSpot(book: recent) }
                            .buttonStyle(.plain)
                    }
                    if !removed {
                        HStack {
                            Text("\(books.count) 本").font(.subheadline).foregroundStyle(.secondary)
                            Spacer()
                            Toggle(isOn: $pinnedOnly) { Label("常读", systemImage: pinnedOnly ? "star.fill" : "star") }
                                .toggleStyle(.button).font(.subheadline)
                        }
                    }
                    if books.isEmpty {
                        VStack(spacing: 16) {
                            ContentUnavailableView(removed ? "暂无已删除书籍" : pinnedOnly ? "暂无常读书籍" : search.isEmpty ? "暂无书籍" : "未找到书籍", systemImage: "books.vertical")
                            if search.isEmpty && !removed && !pinnedOnly { Button("导入书籍") { importing = true }.buttonStyle(ReaderActionStyle(prominent: true)) }
                        }.padding(.vertical, 32)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 132), spacing: 20)], alignment: .leading, spacing: 28) {
                            ForEach(books) { book in
                                Button { if removed { Task { await store.remove(book, deleted: false) } } else { selected = book } } label: {
                                    VStack(alignment: .leading, spacing: 10) {
                                        MobileBookCover(book: book, url: store.coverURL(book))
                                        Text(book.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                                        if !book.author.isEmpty { Text(book.author).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                                        HStack { Text(book.progress > 0 ? "\(Int(book.progress * 100))%" : book.format.uppercased()); Spacer(); if book.pinned { Image(systemName: "star.fill").foregroundStyle(.orange) } }.font(.caption).foregroundStyle(.secondary)
                                    }
                                }.buttonStyle(.plain).contextMenu {
                                    if removed { Button("恢复", systemImage: "arrow.uturn.backward") { Task { await store.remove(book, deleted: false) } } }
                                    else {
                                        if let id = book.fanqieID {
                                            let source = FQBook(id:id,title:book.title,author:book.author,category:book.fanqieCategory ?? "")
                                            Button("更新章节",systemImage:"arrow.clockwise") { store.downloads.start(source); discover = .downloads }
                                            Button("补齐评论",systemImage:"bubble.left") { store.downloads.start(source,comments:true); discover = .downloads }
                                        }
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
            .background(MobilePalette.surface)
            .navigationTitle(removed ? "最近删除" : "页间")
            .searchable(text: $search, prompt: "书名、作者")
            .toolbar { ToolbarItemGroup(placement: .topBarTrailing) {
                Button("找书",systemImage:"books.vertical") { discover = .browse }.accessibilityIdentifier("library.discover")
                if store.importing { ProgressView() }
                else { Button("导入", systemImage: "plus") { importing = true } }
                Menu { Button("书库备份", systemImage: "externaldrive") { backup = true }; Button("设备迁移", systemImage: "arrow.left.arrow.right") { transferURL = nil; transfer = true }; Button(removed ? "返回书库" : "最近删除", systemImage: "trash") { removed.toggle(); pinnedOnly = false; search = "" }; Button("设置", systemImage: "gearshape") { settings = true } } label: { Image(systemName: "ellipsis.circle") }.accessibilityIdentifier("library.more")
            } }
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "epub")!, .pdf, .plainText, UTType(filenameExtension: "cbz") ?? .zip, UTType("local.pagebetween.fb2") ?? .xml], allowsMultipleSelection: true) { result in
                switch result { case .success(let urls): store.reviewImport(urls); case .failure(let error): store.error = error.localizedDescription }
            }
            .sheet(item: $store.importDraft) { draft in
                ImportScreen(draft: draft) { choices in Task { await store.importBooks(choices) } }
                    .presentationDetents(draft.items.count == 1 ? [.medium, .large] : [.large])
                    .presentationDragIndicator(.visible)
            }
            .fullScreenCover(item: $selected) { book in ReaderScreen(book: book, store: store) }
            .sheet(item: $discover) { FanqieScreen(store: store, jobsOnly: $0 == .downloads) }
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

private struct ReadingSpot: View {
    let book: MobileBook
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(book.title).font(.system(.title2, design: .serif).weight(.bold)).lineLimit(2)
            HStack {
                Text(book.chapter).lineLimit(1)
                Spacer()
                Text(book.progress, format: .percent.precision(.fractionLength(0))).monospacedDigit()
            }.font(.subheadline)
            ProgressView(value: book.progress).tint(MobilePalette.accent)
            Label("继续阅读", systemImage: "book.pages")
                .font(.subheadline.bold())
                .foregroundStyle(MobilePalette.paper)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(MobilePalette.accent, in: RoundedRectangle(cornerRadius: 10))
                .padding(.top, 6)
        }
        .foregroundStyle(MobilePalette.ink)
        .padding(20).padding(.bottom, 76)
        .background(alignment: .bottomTrailing) {
            Image("paper-boat").resizable().scaledToFill()
                .frame(height: 152, alignment: .trailing)
                .opacity(scheme == .dark ? 0.5 : 1)
                .mask(LinearGradient(colors: [.clear, .white, .white], startPoint: .top, endPoint: .bottom))
                .accessibilityHidden(true)
        }
        .background(MobilePalette.lake)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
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
        .shadow(color: .black.opacity(0.14), radius: 6, y: 4)
        .accessibilityHidden(true)
        .task(id: url) { image = await Task.detached(priority: .utility) { UIImage(contentsOfFile: url.path) }.value }
    }
}
