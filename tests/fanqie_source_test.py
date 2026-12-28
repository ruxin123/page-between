import threading
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from zipfile import ZipFile

import book_source
import fanqie_source as source
from book_import import epub_metadata, extract_zip
from vendor.fanqie_app import RetryableBatchError


BOOK_ID = "1000000000000000000"
REF = source.PREFIX + BOOK_ID
CHAPTERS = [
    {"itemId": str(int(BOOK_ID) + n), "title": f"第{n}章 & 示例"} for n in (1, 2, 3)
]
BOOK = {
    "ref": REF,
    "title": "示例 & 作品",
    "author": "作者",
    "chapter_count": len(CHAPTERS),
}


def app_client(chapters):
    client = Mock()

    def fetch_chapters(ids, _book_id, *, on_batch, max_rounds):
        bodies = {
            item: f"<article><p>原创段落 {item} &amp; 测试</p></article>"
            for item in ids
            if item in chapters
        }
        on_batch(ids, bodies)
        return bodies

    client.fetch_chapters.side_effect = fetch_chapters
    return client


def reader_page(item, **changes):
    chapter = {
        "bookId": BOOK_ID, "itemId": item, "isChapterLock": False,
        "chapterWordNumber": "19", "content": f"<p>{item}</p>",
    }
    chapter.update(changes)
    return {"reader": {"chapterData": chapter}}, True


class ReaderDownload(unittest.TestCase):
    def test_parallel_books_share_a_bounded_chapter_pool(self):
        from concurrent.futures import ThreadPoolExecutor

        lock = threading.Lock()
        full = threading.Event()
        release = threading.Event()
        active = set()
        items = [str(index) for index in range(20)]
        books = {name: {} for name in ("first", "second", "third")}

        def read(ident, item):
            with lock:
                active.add((ident, item))
                if len(active) == 12:
                    full.set()
            release.wait(5)
            with lock:
                active.remove((ident, item))
            return [ident, item]

        with patch.object(source, "reader_body", side_effect=read), ThreadPoolExecutor(3) as pool:
            jobs = [
                pool.submit(source.download_reader, ident, items, bodies, Mock(), len(items))
                for ident, bodies in books.items()
            ]
            try:
                self.assertTrue(full.wait(3))
                with lock:
                    self.assertEqual(len(active), 12)
                    for ident in books:
                        self.assertLessEqual(sum(key == ident for key, _ in active), 8)
            finally:
                release.set()
            for job in jobs:
                job.result(timeout=5)
            for ident, bodies in books.items():
                self.assertEqual(bodies, {item: [ident, item] for item in items})

    def test_disk_resume_after_restart_reuses_valid_out_of_order_chapters(self):
        import server
        ids = [row["itemId"] for row in CHAPTERS]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(server, "SOURCE_PARTIALS", Path(tmp)),
            patch.object(server, "SOURCE_TASKS", {}),
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=([("", CHAPTERS)], CHAPTERS)),
            patch.object(source, "FanqieAppApi", return_value=app_client([])),
        ):
            root = Path(tmp)
            folder = root / BOOK_ID

            def interrupt(ident, items, received, progress, total):
                # Last chapter finishes first, then the process stops.
                received[ids[-1]] = ["已完成的末章"]
                received[ids[1]] = ["即将损坏的章节"]
                raise InterruptedError()

            with patch.object(source, "download_reader", side_effect=interrupt):
                with self.assertRaises(InterruptedError):
                    source.acquire(REF, root / "incomplete", Mock(), checkpoint={"folder": folder})
            self.assertFalse((root / "incomplete").exists())
            server.restore_source_downloads()
            paused, = server.SOURCE_TASKS.values()
            self.assertEqual(paused["status"], "paused")
            self.assertEqual(paused["progress"], {"done": 2, "total": 3})
            (folder / f"{ids[1]}.json").write_text('{"body":["修改过的章节"],"hash":"wrong"}')

            def read(ident, item):
                return [item]

            with patch.object(source, "reader_body", side_effect=read) as fetch:
                epub = source.acquire(REF, root / "finished", Mock(), checkpoint={"folder": folder})
            self.assertCountEqual([call.args[1] for call in fetch.call_args_list], ids[:2])
            self.assertEqual(source.previous_snapshot(epub)[1], ids)
            with ZipFile(epub) as archive:
                self.assertIn("已完成的末章", archive.read(f"EPUB/c{ids[-1]}.xhtml").decode())

    def test_early_library_entry_survives_holes_restart_and_final_import(self):
        import book_import
        import server
        from concurrent.futures import ThreadPoolExecutor

        ids = [row["itemId"] for row in CHAPTERS]
        volumes = [("第一卷", CHAPTERS[:2]), ("第二卷", CHAPTERS[2:])]
        first_published = threading.Event()
        interrupt = threading.Event()

        def partial(ident, pending, received, progress, total):
            for item in (ids[2], ids[0]):
                received[item] = ["段落 " + item]
                progress(len(received), total)
            first_published.set()
            interrupt.wait(5)
            raise InterruptedError()

        def download():
            return server.source_download({"ref": REF, "parse": False})

        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp) / "data"
            root = data / "books"
            with (
                patch.object(server, "DATA", data),
                patch.object(server, "BOOK_ROOT", root),
                patch.object(book_import, "BOOK_ROOT", root),
                patch.object(server, "SOURCE_PARTIALS", Path(tmp) / "saved"),
                patch.object(book_source, "DOWNLOADS", Path(tmp) / "downloads"),
                patch.object(server, "SOURCE_TASKS", {}),
                patch.object(source, "details", return_value=BOOK),
                patch.object(source, "directory", return_value=(volumes, CHAPTERS)),
                ThreadPoolExecutor(1) as worker,
                patch.object(server, "SOURCE_WORKERS", worker),
                patch.object(server.fanqie_offline, "enqueue") as enqueue,
            ):
                with patch.object(source, "download_reader", side_effect=partial):
                    job = download()
                    try:
                        self.assertTrue(first_published.wait(3))
                        task = server.SOURCE_TASKS[job["id"]]
                        self.assertEqual(task["status"], "downloading")
                        self.assertEqual(task["progress"], {"done": 2, "total": 3})
                        self.assertEqual(task["book"]["readable"], 1)
                        preview, = server.library()["books"]
                        self.assertEqual(preview["id"], task["book"]["id"])
                        novels = next(f for f in server.library()["folders"] if f["name"] == "小说")
                        self.assertEqual(novels["books"], [preview["id"]])
                        self.assertEqual(preview["sourcePending"], 3)
                        self.assertEqual(len(preview["chapters"]), 1)
                        first_url = preview["chapters"][0]["url"]
                        first = server.path_for(first_url)
                        stamp = first.stat().st_mtime_ns
                        self.assertIn(ids[0], first.read_text())
                        self.assertEqual(source.previous_snapshot(server.path_for(preview["originalUrl"]))[1], ids[:1])
                        server.update_book(preview["id"], {"onShelf": True})
                    finally:
                        interrupt.set()
                    worker.submit(lambda: None).result(3)
                    self.assertEqual(task["status"], "error")
                server.SOURCE_TASKS.clear()
                server.restore_source_downloads()
                paused, = server.SOURCE_TASKS.values()
                self.assertEqual(paused["book"]["id"], preview["id"])
                with patch.object(source, "reader_body", return_value=["补齐的正文"]) as fetch:
                    job = download()
                    worker.submit(lambda: None).result(3)
                fetch.assert_called_once_with(BOOK_ID, ids[1])
                task = server.SOURCE_TASKS[job["id"]]
                self.assertEqual(task["status"], "ready", task)
                final, = server.library()["books"]
                self.assertFalse(final.get("sourcePending"))
                self.assertTrue(final["onShelf"])
                self.assertEqual(final["id"], preview["id"])
                self.assertEqual(final["chapters"][0]["url"], first_url)
                self.assertEqual(first.stat().st_mtime_ns, stamp)
                self.assertEqual(source.previous_snapshot(server.path_for(final["originalUrl"]))[1], ids)
                self.assertEqual([row["title"] for row in final["toc"]], ["第一卷", "第二卷"])
                self.assertFalse((server.SOURCE_PARTIALS / BOOK_ID).exists())
                self.assertEqual([server.fanqie_offline.chapter_ids(*call.args)
                                  for call in enqueue.call_args_list], [ids[:1], ids[1:]])

    def test_first_slow_probe_does_not_stall_other_chapters(self):
        chapters = [
            {"itemId": str(int(BOOK_ID) + i), "title": str(i)} for i in range(12)
        ]
        ids = [ch["itemId"] for ch in chapters]
        later = threading.Event()

        def read(ident, item):
            if item == ids[0]:
                self.assertTrue(later.wait(3))
            elif item == ids[-2]:
                later.set()
            return [item]

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=([("", chapters)], chapters)),
            patch.object(source, "reader_body", side_effect=read),
        ):
            epub = source.acquire(REF, Path(tmp) / "book", Mock())
            self.assertEqual(source.previous_snapshot(epub)[1], ids)

    def test_duplicate_bodies_do_not_discard_unrelated_saved_chapters(self):
        ids = [row["itemId"] for row in CHAPTERS]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=([("", CHAPTERS)], CHAPTERS)),
            patch.object(source, "reader_body", side_effect=lambda _, i: [i if i == ids[1] else "重复正文"]),
        ):
            folder = Path(tmp) / "chapters"
            with self.assertRaisesRegex(ValueError, "重复"):
                source.acquire(REF, Path(tmp) / "book", Mock(), checkpoint={"folder": folder})
            self.assertEqual(list(source.ChapterFiles(folder, ids)), [ids[1]])

    def test_reader_download_checks_preview_and_preserves_order(self):
        ids = [row["itemId"] for row in CHAPTERS]

        def page(path):
            item = path.split("/")[-1]
            if item == ids[0]:
                return reader_page(item, content="<body><p><p>\ue3e9家 &amp; 阅读。</p></p></body>",
                                   chapterWordNumber="6")
            return reader_page(item, isChapterLock=True, chapterWordNumber="119")

        def alternate(url, params, *, timeout):
            item = params["item_id"]
            self.assertEqual(url, source.CHAPTER_API)
            self.assertEqual(params, {"action": "content", "item_id": item})
            self.assertIn(item, ids[1:])
            raw = f"<p>{item}</p><p>{'文' * 100}</p>"
            if item == ids[-1]:
                raw = f"<html><body><h1>标题</h1>{raw}</body></html>"
            response = Mock()
            response.json.return_value = {"code": 0, "content": raw}
            return response

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=([("", CHAPTERS)], CHAPTERS)),
            patch.object(source, "page_state", side_effect=page),
            patch.object(source, "fetch", side_effect=alternate) as fetch,
            patch.object(source, "FanqieAppApi") as legacy,
        ):
            progress = Mock()
            epub = source.acquire(REF, Path(tmp) / "book", progress)
            legacy.assert_not_called()
            progress.assert_called_with(3, 3)
            self.assertEqual(fetch.call_count, 2)
            self.assertEqual(source.previous_snapshot(epub)[1], ids)
            with ZipFile(epub) as archive:
                texts = [archive.read(f"EPUB/c{item}.xhtml").decode() for item in ids]
                self.assertIn("<p>在家 &amp; 阅读。</p>", texts[0])
                for item, text in zip(ids[1:], texts[1:]):
                    self.assertIn(f"<p>{item}</p><p>{'文' * 100}</p>", text)

    def test_empty_content_then_timeout_retries_only_the_content_request(self):
        item = CHAPTERS[0]["itemId"]
        preview = reader_page(item, isChapterLock=True, chapterWordNumber="119")
        empty, complete = Mock(), Mock()
        empty.json.return_value = {"code": -1, "content": ""}
        complete.json.return_value = {"code": 0, "content": f"<p>{item}</p><p>{'文' * 100}</p>"}
        with (
            patch.object(source, "page_state", return_value=preview) as page,
            patch.object(source, "fetch", side_effect=[empty, ValueError("超时"), complete]) as fetch,
            patch.object(source.time, "sleep") as sleep,
        ):
            self.assertEqual(source.reader_body(BOOK_ID, item), [item, "文" * 100])
            page.assert_called_once_with(f"/reader/{item}")
            self.assertEqual(fetch.call_count, 3)
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [2, 5])

    def test_shared_content_limit_leaves_official_pages_available(self):
        from concurrent.futures import ThreadPoolExecutor
        lock = threading.Lock()
        release, full = threading.Event(), threading.Event()
        active = peak = 0

        def alternate(_url, params, **kwargs):
            nonlocal peak, active
            with lock:
                active += 1
                peak = max(peak, active)
                if active == 2:
                    full.set()
            release.wait(4)
            with lock:
                active -= 1
            result = Mock()
            result.json.return_value = {"code": 0, "content": f"<p>{params['item_id']}正文</p>"}
            return result

        def preview(path):
            item = path.split("/")[-1]
            return reader_page(item, isChapterLock=item != "direct", chapterWordNumber=str(len(item)))

        with (
            patch.object(source, "page_state", side_effect=preview),
            patch.object(source, "fetch", side_effect=alternate),
            ThreadPoolExecutor(6) as pool,
        ):
            ids = [chapter["itemId"] for chapter in CHAPTERS]
            jobs = [pool.submit(source.reader_body, BOOK_ID, item) for item in ids]
            try:
                self.assertTrue(full.wait(2))
                direct = pool.submit(source.reader_body, BOOK_ID, "direct")
                self.assertEqual(direct.result(timeout=2), ["direct"])
            finally:
                release.set()
            self.assertEqual([job.result() for job in jobs], [[item + "正文"] for item in ids])
            self.assertEqual(peak, 2)

    def test_gap_is_revisited_while_later_chapters_keep_downloading(self):
        items = [str(i) for i in range(32)]
        calls = []
        bodies = {}

        def read(_book, item):
            calls.append(item)
            return [] if item == "0" and calls.count(item) == 1 else [item]

        with (
            patch.object(source, "CHAPTERS_PER_BOOK", 1),
            patch.object(source, "reader_body", side_effect=read),
        ):
            source.download_reader(BOOK_ID, items, bodies, Mock(), len(items))
        self.assertEqual(calls[:3], ["0", "1", "0"])
        self.assertCountEqual(calls, items + ["0"])
        self.assertEqual(bodies, {item: [item] for item in items})

    def test_outage_stops_refilling_the_queue(self):
        with (
            patch.object(source, "CHAPTERS_PER_BOOK", 1),
            patch.object(source, "reader_body", return_value=[]) as read,
        ):
            source.download_reader(BOOK_ID, [str(i) for i in range(100)], {}, Mock(), 100)
        self.assertEqual(read.call_count, 3)

    def test_rejects_partial_wrong_or_malformed_body(self):
        item = CHAPTERS[0]["itemId"]
        page = reader_page(item, isChapterLock=True, chapterWordNumber="100")
        with (
            patch.object(source, "page_state", return_value=page),
            patch.object(source.time, "sleep"),
            patch.object(source, "fetch") as fetch,
        ):
            for bad in (
                f"<p>{item}</p>", "<p>" + "错" * 100 + "</p>",
                f"<p>{item}{'文' * 81}\ufffd</p>", f"<p>{item}{'文' * 81}",
                "<html><body><p>请登录</p></body></html>",
            ):
                fetch.return_value.json.return_value = {"code": 0, "content": bad}
                self.assertEqual(source.reader_body(BOOK_ID, item), [])
            fetch.return_value.json.return_value = {"code": 1, "content": f"<p>{item}{'文' * 81}</p>"}
            self.assertEqual(source.reader_body(BOOK_ID, item), [])

    def test_wrong_identity_and_paid_chapters_do_not_contact_alternate(self):
        item = CHAPTERS[0]["itemId"]
        with (
            patch.object(source, "page_state") as state,
            patch.object(source, "fetch") as fetch,
        ):
            state.return_value = reader_page(item, bookId="wrong", isChapterLock=True)
            self.assertEqual(source.reader_body(BOOK_ID, item), [])
            state.return_value = reader_page(item, isPaidStory=True, isChapterLock=True)
            with self.assertRaisesRegex(ValueError, "付费"):
                source.download_reader(BOOK_ID, [item], {}, Mock(), 1)
            fetch.assert_not_called()

    def test_transient_reader_error_retries_only_missing_chapter(self):
        ids = [row["itemId"] for row in CHAPTERS]
        checkpoint = {"ids": ids, "bodies": {item: [item] for item in ids[:2]}}
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=([("", CHAPTERS)], CHAPTERS)),
            patch.object(source, "page_state", side_effect=[ValueError(), reader_page(ids[-1])]) as page,
            patch.object(source.time, "sleep") as sleep,
            patch.object(source, "FanqieAppApi") as legacy,
        ):
            source.acquire(REF, Path(tmp) / "book", Mock(), checkpoint=checkpoint)
            sleep.assert_called_once_with(2)
            self.assertEqual([call.args for call in page.call_args_list], [(f"/reader/{ids[-1]}",)] * 2)
            legacy.assert_not_called()


class FanqieSource(unittest.TestCase):
    def test_chapter_body_accepts_both_app_layouts_and_rejects_generic_pages(self):
        self.assertEqual(
            source.chapter_body("<article><p><blk>正文 &amp; 整理</blk></p></article>"),
            ["正文 & 整理"],
        )
        app_body = '<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><head/><body><h1><blk>示例</blk></h1><p><blk>第一段。</blk></p><p/><p><blk>第二段。</blk></p></body></html>'
        self.assertEqual(source.chapter_body(app_body), ["第一段。", "第二段。"])
        self.assertEqual(
            source.chapter_body(
                "<html><body><h1>请登录</h1><p>页面提醒</p></body></html>"
            ),
            [],
        )
        self.assertEqual(
            source.chapter_body(app_body.replace("第一段。", "坏字\ufffd")), []
        )

    @patch.object(source, "download_reader", new=lambda *args: None)
    def test_invalid_preflight_response_does_not_list_unrequested_chapters(self):
        chapters = [
            dict(itemId=str(int(BOOK_ID) + n), title=f"第 {n} 章") for n in range(1, 6)
        ]
        client = Mock()
        client.fetch_chapters.side_effect = lambda ids, _, *, on_batch, max_rounds: (
            on_batch(ids, {ids[-1]: "<html><p>无章节。</p></html>"})
        )
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(source, "details", return_value=BOOK),
            patch.object(
                source, "directory", return_value=([("卷", chapters)], chapters)
            ),
            patch.object(source, "FanqieAppApi", return_value=client),
        ):
            target = Path(temporary) / "download"
            with self.assertRaisesRegex(ValueError, "抽查正文无法识别，已取得 0 / 5"):
                source.acquire(REF, target, Mock())
            self.assertFalse(target.exists())
            client.fetch_chapters.assert_called_once()

    @patch.object(source, "download_reader", new=lambda *args: None)
    def test_missing_upstream_data_retries_once_and_reports_download_progress(self):
        for payload in ({}, {"data": {}}, []):
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as temporary:
                target = Path(temporary) / "download"
                client = source.FanqieAppApi(interval=0)
                response = Mock(status_code=200, content=b"{}")
                response.json.return_value = payload
                with (
                    patch.object(source, "details", return_value=BOOK),
                    patch.object(source, "directory", return_value=([("卷", CHAPTERS)], CHAPTERS)),
                    patch.object(source, "FanqieAppApi", return_value=client),
                    patch.object(client, "ensure_ready"),
                    patch("vendor.fanqie_app._build_query", return_value=""),
                    patch("vendor.fanqie_app.sign_request", return_value={}),
                    patch.object(client.session, "get", return_value=response) as request,
                    patch("vendor.fanqie_app.time.sleep") as wait,
                ):
                    with self.assertRaisesRegex(ValueError, "番茄未返回章节正文，已取得 0 / 3 章"):
                        source.acquire(REF, target, Mock())
                    self.assertEqual(request.call_count, 2)
                    wait.assert_called_once_with(15)
                    self.assertFalse(target.exists())

    def test_transient_failure_retries_same_batch_and_keeps_progress(self):
        first, second = (chapter["itemId"] for chapter in CHAPTERS[:2])
        receive = Mock()
        client = source.FanqieAppApi(batch_size=1, interval=0)
        try:
            with (
                patch.object(
                    client,
                    "_fetch_batch",
                    side_effect=[
                        {first: "first"},
                        RetryableBatchError("HTTP 503", 20),
                        {second: "second"},
                    ],
                ) as fetch,
                patch("vendor.fanqie_app.time.sleep") as wait,
            ):
                self.assertEqual(
                    client.fetch_chapters([first, second], BOOK_ID, on_batch=receive),
                    {first: "first", second: "second"},
                )
                self.assertEqual(
                    [call.args[0] for call in fetch.call_args_list],
                    [[first], [second], [second]],
                )
                self.assertEqual(receive.call_count, 2)
                wait.assert_called_once_with(20)
        finally:
            client.close()

    def test_search_preserves_long_ids_and_paginates(self):
        result = {
            "ret_data": [
                {
                    "book_id": BOOK_ID,
                    "title": BOOK["title"],
                    "author": BOOK["author"],
                    "score": "9.1",
                    "creation_status": 1,
                }
            ],
            "has_more": True,
            "offset": 10,
        }
        with patch.object(source, "api_data", return_value=result) as fetch:
            response = book_source.call(
                {"operation": "search", "provider": "fanqie", "query": "旧书名"}
            )
            self.assertEqual(response["rows"][0]["ref"], REF)
            self.assertEqual(response["rows"][0]["rating"], "9.1")
            self.assertIs(response["rows"][0]["serial"], True)
            self.assertEqual(response["next_cursor"], "10")
            self.assertEqual(fetch.call_args.args[1]["q"], "旧书名")

    def test_writer_uses_public_profile_id_not_publishing_id(self):
        profile = "12345678901234"
        web = {"author_id": BOOK_ID, "username": "示例作家", "fans_count": "32"}
        with tempfile.TemporaryDirectory() as folder, patch.object(source, "WRITERS", Path(folder)/"names.json"), \
             patch.object(source, "page_state", return_value=({"page":{
                 "bookId":BOOK_ID, "bookName":"另一部", "authorName":"示例作家", "chapterTotal":3,
                 "authorId":profile}}, False)) as page, patch.object(source, "api_data", return_value=web) as api:
            result = book_source.call({"operation":"writerLookup", "provider":"fanqie",
                                       "query":"示例作家", "ref":REF})
            self.assertEqual(result["author"]["id"], profile)
            self.assertEqual(source.lookup_writer("示例作家")["id"], profile)
            page.assert_called_once()
            self.assertEqual(api.call_args.args[1], {"id":profile})
            api.return_value = {**web, "username":"另一位"}
            self.assertIsNone(source.lookup_writer("示例作家"))

    def test_writer_links_pagination_and_malformed_rows(self):
        profile = "9999999999999999"
        book = dict(book_id=BOOK_ID, book_name="夜行", word_number="3.2", word_number_unit="万",
                    category="·悬疑·推理", creation_status="0", thumb_uri="https://example.com/file")
        info = {"username":"作家", "author_id":"1"}
        state = {"author":{"userInfo":info, "bookListRes":{"book_list":[book]*10, "total_count":11}}}
        with patch.object(source, "writer_names"), patch.object(source, "page_state", return_value=(state,True)):
            first = source.search(source.SITE + "/author-page/" + profile + "?from=share")
        self.assertEqual(first["next_cursor"], "1")
        self.assertEqual(first["author"]["id"], profile)
        row, = first["rows"]
        self.assertEqual((row["ref"],row["category"],row["words"],row["cover"]),(REF,"悬疑",32000,""))
        self.assertIs(row["serial"], False)
        with patch.object(source, "api_data", return_value={"book_list":[None,book],"total_count":11}) as api:
            second = book_source.call({"operation":"writerBooks", "provider":"fanqie","id":profile,"cursor":"1"})
            self.assertIsNone(second["next_cursor"])
            self.assertEqual(api.call_args.args[1], {"id":profile,"page_index":1})
        for ident, cursor in [("../page/1",None),("1",0),("1","-2"),(None,"1")]:
            with self.assertRaises(ValueError):
                source.writer_books(ident, cursor)
        with self.assertRaises(ValueError):
            source.search("https://example.com/author-page/1234")

    def test_writer_name_only_from_web_and_empty_response(self):
        with patch.object(source, "writer_names", return_value=None), patch.object(source, "fetch") as fetch, \
             patch.object(source, "api_data", return_value={"username":"同名","author_id":"321"}):
            fetch.return_value.json.return_value = {"data":{"author_data":{"user_id":"123"}}}
            self.assertEqual(source.lookup_writer("同名")["id"], "123")
            self.assertIsNone(source.lookup_writer("不同名"))
            fetch.return_value.json.side_effect = ValueError
            self.assertIsNone(source.lookup_writer("同名"))

    def test_discover_defaults_to_recommendations(self):
        with patch.object(source, "discover") as discover:
            book_source.call({"operation": "discover", "provider": "fanqie"})
            discover.assert_called_once_with("1", "", "recommend", 0)

    def test_rank_rotation_paginates_within_the_selected_category_and_wraps(self):
        def state(path, *, rank, params):
            self.assertEqual(path, "/rank/1_2_1014" if params else "/rank/1_2")
            self.assertTrue(rank)
            offset = params["offset"] if params else 0
            return {
                "rank": {
                    "total_num": 20,
                    "rankCategoryTypeList": {"male": [{"id": "1014", "name": "悬疑脑洞"}]},
                    "book_list": [
                        {"bookId": str(int(BOOK_ID) + offset), "bookName": "示例", "curent_category_id": 1014}
                    ],
                }
            }, False

        with patch.object(source, "page_state", side_effect=state):
            first = source.discover("1", "", "2")
            self.assertEqual(first["rows"][0]["category"], "悬疑脑洞")
            second = source.discover("1", "1014", "2", first["next_offset"])
            self.assertNotEqual(first["rows"][0]["ref"], second["rows"][0]["ref"])
            self.assertEqual(first["rows"][0]["rank"], 1)
            self.assertEqual(second["rows"][0]["rank"], 11)
            self.assertEqual(second["next_offset"], 0)
            with self.assertRaises(ValueError):
                source.discover("1", "1014", "2", 9)

    def test_facts_and_direct_details_expose_the_same_source_rating(self):
        book = {
            "title": "示例",
            "score": " 9.3 ",
            "word_count": "12345",
            "creation_status": 1,
            "cover_url": "https://p3-reading-sign.fqnovelpic.com/test.jpg",
        }
        response = Mock()
        response.json.return_value = {"err_no": 0, "data": {"book_data": book}}
        with (
            patch.object(source, "fetch", return_value=response) as fetch,
            patch.object(source, "details", return_value=dict(BOOK)),
        ):
            self.assertEqual(source.facts([REF])["rows"][0]["rating"], "9.3")
            self.assertEqual(fetch.call_args.args[1]["book_id"], BOOK_ID)
            self.assertEqual(
                book_source.call({"operation": "details", "ref": REF})["rating"], "9.3"
            )
            book["score"] = "0"
            self.assertNotIn("rating", source.facts([REF])["rows"][0])

    @patch.object(source, "download_reader", new=lambda *args: None)
    def test_update_appends_only_new_text_and_refuses_a_reordered_directory(self):
        ids = [chapter["itemId"] for chapter in CHAPTERS]
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = source.write_epub(
                root / "original.epub",
                BOOK,
                [("第一卷", CHAPTERS[:2])],
                {ids[0]: ["原正文"], ids[1]: ["另一章"]},
            )
            client = app_client(ids[2:])
            with (
                patch.object(source, "details", return_value=BOOK),
                patch.object(source, "directory") as directory,
                patch.object(source, "FanqieAppApi", return_value=client),
            ):
                reordered = [CHAPTERS[1], CHAPTERS[0], CHAPTERS[2]]
                directory.return_value = [("第一卷", reordered)], reordered
                with self.assertRaisesRegex(ValueError, "顺序"):
                    source.acquire(REF, root / "reordered", Mock(), previous=original)
                client.fetch_chapters.assert_not_called()
                self.assertFalse((root / "reordered").exists())
                directory.return_value = [("第一卷", CHAPTERS)], CHAPTERS
                update = source.acquire(REF, root / "new", Mock(), previous=original)
                self.assertEqual(
                    [
                        call.args[0]
                        for call in client.fetch_chapters.call_args_list
                        if call.args[0]
                    ],
                    [ids[2:]],
                )
                with ZipFile(update) as current, ZipFile(original) as previous:
                    for ident in ids[:2]:
                        name = f"EPUB/c{ident}.xhtml"
                        self.assertEqual(current.read(name), previous.read(name))
                self.assertIsNone(
                    source.acquire(REF, root / "latest", Mock(), previous=update)
                )

    def test_paid_and_incomplete_directories_fail_before_downloading(self):
        payload = {"chapterListWithVolume": [CHAPTERS[:2]]}
        with patch.object(source, "api_data", return_value=payload):
            with self.assertRaisesRegex(ValueError, "目录不完整"):
                source.directory(BOOK_ID, 3)
            payload["chapterListWithVolume"] = [
                [{**CHAPTERS[0], "needPay": 1}, *CHAPTERS[1:]]
            ]
            with self.assertRaisesRegex(ValueError, "付费章节"):
                source.directory(BOOK_ID, 3)

    @patch.object(source, "download_reader", new=lambda *args: None)
    def test_download_requires_every_chapter_and_keeps_epub_order(self):
        ordered = [("第一卷", CHAPTERS[:2]), ("第二卷", CHAPTERS[2:])]
        ids = [chapter["itemId"] for chapter in CHAPTERS]
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(source, "details", return_value=BOOK),
            patch.object(source, "directory", return_value=(ordered, CHAPTERS)),
            patch.object(source, "FanqieAppApi") as client,
        ):
            root = Path(temporary)
            progress = Mock()
            checkpoint = {}
            client.return_value = app_client(ids[:2])
            with self.assertRaisesRegex(ValueError, "2 / 3"):
                source.acquire(
                    REF, root / "incomplete", progress, checkpoint=checkpoint
                )
            self.assertFalse((root / "incomplete").exists())
            client.return_value = app_client(ids[2:])
            path = source.acquire(REF, root / "first", progress, checkpoint=checkpoint)
            self.assertEqual(
                client.return_value.fetch_chapters.call_args_list[0].args[0], ids[2:]
            )
            progress.assert_called_with(3, 3)
            with ZipFile(path) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(archive.infolist()[0].filename, "mimetype")
            content = root / "content"
            extract_zip(path, content)
            with patch("book_import.url_for", side_effect=lambda entry: str(entry)):
                metadata = epub_metadata(content)
            self.assertEqual(metadata["title"], BOOK["title"])
            self.assertEqual(
                [row["title"] for row in metadata["chapters"]],
                [chapter["title"] for chapter in CHAPTERS],
            )
            self.assertEqual(
                [volume["title"] for volume in metadata["toc"]], ["第一卷", "第二卷"]
            )
            client.return_value = app_client(ids)
            self.assertEqual(
                path.read_bytes(),
                source.acquire(REF, root / "second", progress).read_bytes(),
            )


class FanqieDiscussion(unittest.TestCase):
    def test_mall_charts_preserve_upstream_order_and_audience(self):
        books = [{"book_id": str(int(BOOK_ID) + rank), "book_name": "作品 " + str(rank),
                  "read_cnt_text": "13万人在读", "score": "9.3", "creation_status": "0",
                  "thumb_url": "https://p3-reading-sign.fqnovelpic.com/example.jpg"} for rank in range(30)]
        for key, sub in [("recommend", 0), ("finished", 1)]:
            data = {"cell_view": {"cell_data": [{"cell_name": source.MALL_BOARDS[key], "book_data": books}]}}
            with patch.object(source, "api_data", return_value=data) as get:
                result = source.discover("1", "", key)
                self.assertEqual(get.call_args.args[1]["cell_sub_id"], sub)
                self.assertEqual(result["rows"][-1]["rank"], 30)
                self.assertEqual(result["rows"][0]["audience"], "13万人在读")
                self.assertEqual(result["rows"][1]["title"], "作品 1")
                self.assertFalse(result["rows"][1]["serial"])
                self.assertIsNone(result["next_offset"])
        with patch.object(source, "fetch") as get:
            get.return_value.json.return_value = {"book_list": books}
            self.assertEqual(source.discover("1", "", "peak")["rows"][0]["ref"], REF)
        with patch.object(source, "api_data", return_value=data), self.assertRaises(ValueError):
            source.discover("1", "", "recommend")

    def test_discussion_normalizes_chapter_and_paragraph_responses(self):
        chapter = CHAPTERS[0]["itemId"]
        base = {"group_id": chapter, "book_id": BOOK_ID, "comment_id": "123",
                "text": "看到了", "user_info": {"user_name": "读者", "user_id": "private"},
                "detail_reply_list": [{"text": "回复"}], "digg_count": 21, "reply_count": 1,
                "image_url": ["https://p3-reading-sign.fqnovelpic.com/one~small.jpeg",
                              "https://p6-reading-sign.fqnovelpic.com/one~large.jpeg",
                              "https://example.invalid/image.jpeg"]}
        payload = {"operation": "comments", "provider": "fanqie", "ref": REF, "chapter": chapter}
        page = {"comments": [base, dict(base, comment_pos={"start_para_index": 1}),
                             dict(base, group_id=BOOK_ID), dict(base, book_id=chapter)],
                "count": 2301, "has_more": True, "next_offset": 12, "para_src_content": "示例段落"}
        with patch.object(source, "api_data", return_value=page) as get:
            with self.assertRaises(ValueError):
                book_source.call({**payload, "paragraph": 0})
            get.assert_not_called()
            result = source.comments(REF, chapter, 0)
            self.assertEqual(get.call_args.args[1]["count"], 20)
            self.assertEqual(get.call_args.args[1]["sort"], 1)
            self.assertEqual(get.call_args.args[1]["para_index"], 0)
            self.assertEqual(result["next"], 12)
            row, = result["rows"]
            self.assertEqual(row["likes"], 21)
            self.assertEqual(row["replies"][0]["text"], "回复")
            self.assertNotIn("private", str(result))
            self.assertEqual(row["images"], [base["image_url"][0]])
        with patch.object(source, "api_data", return_value={"comment_cnt": 3, "comment": [base]}) as get:
            result = source.comments(REF, chapter, offset=12)
            self.assertNotIn("para_index", get.call_args.args[1])
            self.assertEqual(get.call_args.args[1]["offset"], 12)
            self.assertEqual(result["count"], 3)
            self.assertIsNone(result["next"])

    def test_bad_positions_and_unavailable_data(self):
        payload = {"ref": REF, "chapter": CHAPTERS[0]["itemId"]}
        with patch.object(source, "api_data", return_value={}) as get:
            for bad in [{"ref": "x"}, {"chapter": "../"}, {"paragraph": -1}, {"paragraph": True}, {"offset": -1}]:
                with self.assertRaises(ValueError):
                    source.comments(**{**payload, **bad})
            get.assert_not_called()
            with self.assertRaisesRegex(ValueError, "暂时无法"):
                source.comments(**payload)
