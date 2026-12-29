import SwiftUI
import WebKit

struct FQDiscussion: Identifiable {
    let id = UUID()
    var messages: [FQMessage]
    let folder: URL
}

@MainActor final class FQBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var reader: MobileReader?
    init(_ reader: MobileReader) { self.reader = reader }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let reader, let source = reader.book.fanqieID,
            let payload = message.body as? [String: Any], let item = payload["item"] as? String,
            FQAPI.valid(item)
        else {
            replyHandler(nil, nil)
            return
        }
        let files = FQFiles(reader.store.repository.root, reader.book.id)
        let index = payload["index"] as? Int
        Task {
            let threads = await Task.detached { files.discussions(item) }.value
            let defaults = UserDefaults.standard
            if let index {
                if let thread = threads[index], !thread.rows.isEmpty {
                    let limit = max(1, defaults.object(forKey: "fq.display") as? Int ?? 20)
                    reader.discussion = FQDiscussion(messages: Array(thread.rows.prefix(limit)), folder: files.folder)
                }
                replyHandler(nil, nil)
            } else {
                let marks: [FQObject] = threads.compactMap { i, t in
                    t.rows.isEmpty
                        ? nil : ["index": i, "paragraph": t.paragraph ?? i, "count": t.count, "quote": t.quote]
                }
                let waiting =
                    reader.store.downloads.active.contains(source)
                    && files.read(item + "-complete", as: Bool.self) != true
                replyHandler(
                    [
                        "marks": marks, "count": defaults.object(forKey: "fq.count") as? Bool ?? true,
                        "waiting": waiting,
                    ], nil)
            }
        }
    }
}

struct FQCommentSheet: View {
    let thread: FQDiscussion
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(thread.messages.indices, id: \.self) { i in
                    let row = thread.messages[i]
                    message(row)
                    if !row.replies.isEmpty {
                        DisclosureGroup("展开回复") {
                            ForEach(row.replies.indices, id: \.self) { j in
                                message(row.replies[j]).padding(.top, 10)
                            }
                        }.font(.footnote).padding(.leading, 26)
                    }
                    Divider()
                }
            }.padding(.horizontal, 20).padding(.vertical, 24)
        }.overlay(alignment: .topTrailing) {
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark").frame(width: 36, height: 36).background(.thinMaterial, in: Circle())
            }
            .padding(8).accessibilityLabel("关闭评论")
        }.presentationDragIndicator(.visible).presentationDetents([.medium, .large])
    }
    private func message(_ row: FQMessage) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(row.name).font(.footnote.bold())
                if row.author { Text("作者").font(.caption).foregroundStyle(MobilePalette.accent) }
                if row.likes > 0 { Label(String(row.likes), systemImage: "heart").font(.caption) }
            }.foregroundStyle(.secondary).padding(.trailing, 34)
            if !row.text.isEmpty { Text(row.text).font(.body).textSelection(.enabled) }
            ForEach(row.pictures, id: \.self) { name in
                if name.hasSuffix(".jpg"), UUID(uuidString: String(name.dropLast(4))) != nil,
                    let image = UIImage(contentsOfFile: thread.folder.appendingPathComponent(name).path)
                {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 160).clipShape(
                        RoundedRectangle(cornerRadius: 8))
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
