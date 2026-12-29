#if DEBUG
    import Foundation

    final class FanqieUITest: URLProtocol {
        static let mode = ProcessInfo.processInfo.environment["PAGE_BETWEEN_FANQIE_TEST"]
        static let enabled = mode == "1" || mode == "import"
        // Hold chapter two until the test pauses and resumes the download.
        private static let lock = NSLock()
        private static var holdSecond = true
        private static func shouldWait() -> Bool {
            lock.lock()
            defer { lock.unlock() }
            let result = holdSecond
            holdSecond = false
            return result
        }
        static let text = "午后的湖面倒映着一条小船。"
        @MainActor static func prepare(_ store: LibraryStore) async {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(id + ".epub")
            defer { try? FileManager.default.removeItem(at: file) }
            do {
                let content = EPUBContent(
                    title: "旧书来信", author: "River", language: "zh",
                    chapters: [
                        EPUBChapter(title: "第一章 湖畔", body: "<h1>第一章 湖畔</h1><p>风吹过。" + text + "</p>")
                    ])
                try await TextEPUB.create(content: content, destination: file, novel: (id, [id + "1"]))
                await store.importFiles([file])
            } catch { store.error = error.localizedDescription }
        }
        static let id = String(Int.random(in: 1_000_000_000_000_000_000...1_999_999_999_999_999_999))
        static let source: FQAPI = {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [FanqieUITest.self]
            return FQAPI(session: URLSession(configuration: config))
        }()
        override class func canInit(with request: URLRequest) -> Bool { enabled }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() {}
        override func startLoading() {
            let url = request.url!
            let id = Self.id
            let author = "1000000000000000001"
            let title = "湖畔来信"
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let item = query.first { $0.name == "item_id" }?.value ?? url.lastPathComponent
            let text = Self.text
            let book: FQObject = [
                "book_id": id, "book_name": title, "author": "River", "score": "9.4", "category": "随笔",
            ]
            var data: FQObject = [:]
            var state: FQObject?
            switch url.path {
            case let p where p.contains("bookmall"):
                data = ["cell_view": ["cell_data": [["book_data": [book]]]]]
            case let p where p.contains("library/book_list"):
                data = ["book_list": []]
            case let p where p.contains("/search/search/"):
                data = ["ret_data": [book]]
            case "/page/" + id:
                state = [
                    "page": [
                        "bookName": title, "bookId": id, "authorName": "River", "authorId": author,
                        "chapterTotal": "3", "abstract": "小船靠岸时，她拆开了信。",
                    ]
                ]
            case "/author-page/" + author:
                state = [
                    "author": [
                        "userInfo": ["username": "River"], "bookListRes": ["book_list": [book], "total_count": 1],
                    ]
                ]
            case "/api/reader/directory/detail":
                data = [
                    "chapterListWithVolume": [
                        [
                            ["itemId": id + "1", "title": "第一章 湖畔"], ["itemId": id + "2", "title": "第二章 来信"],
                            ["itemId": id + "3", "title": "第三章 归途"],
                        ]
                    ]
                ]
            case let p where p.hasPrefix("/reader/"):
                if item.hasSuffix("2"), Self.shouldWait() { return }
                let content = item.hasSuffix("1") ? "风吹过。" + text : item.hasSuffix("2") ? "她坐在岸边读信。" : "风停了，她踏上归途。"
                state = [
                    "reader": [
                        "chapterData": [
                            "bookId": id, "itemId": item, "isChapterLock": false,
                            "chapterWordNumber": content.count, "content": "<p>\(content)</p>",
                        ]
                    ]
                ]
            case let p where p.contains("/idea/list"):
                data = ["idea_data": ["0": ["idea_count": 1]]]
            case let p where p.contains("/idea/comment_list"):
                data = [
                    "count": 1,
                    "para_src_content": item.hasSuffix("1") ? text : item.hasSuffix("2") ? "她坐在岸边读信。" : "风停了，她踏上归途。",
                    "comments": [
                        [
                            "book_id": id, "group_id": item, "comment_id": "42", "text": "我也想去湖边坐坐。",
                            "user_info": ["user_name": "远山"], "digg_count": 3,
                        ]
                    ],
                ]
            default: data = ["comment_cnt": 0, "comment": []]
            }
            let bytes = try! JSONSerialization.data(withJSONObject: state ?? ["code": 0, "data": data])
            let response =
                state == nil
                ? bytes
                : Data(
                    ("window.__INITIAL_STATE__=" + String(decoding: bytes, as: UTF8.self) + ";window.other={};</script>")
                        .utf8)
            client?.urlProtocol(
                self,
                didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil)!,
                cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: response)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
#endif
