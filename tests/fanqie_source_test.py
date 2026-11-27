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

    def test_rank_rotation_paginates_within_the_selected_category_and_wraps(self):
        def state(path, *, rank, params):
            self.assertEqual(path, "/rank/1_2_1014")
            self.assertTrue(rank)
            offset = params["offset"] if params else 0
            return {
                "rank": {
                    "total_num": 20,
                    "rankCategoryTypeList": {"male": []},
                    "book_list": [
                        {"bookId": str(int(BOOK_ID) + offset), "bookName": "示例"}
                    ],
                }
            }, False

        with patch.object(source, "page_state", side_effect=state):
            first = source.discover("1", "1014", "2")
            second = source.discover("1", "1014", "2", first["next_offset"])
            self.assertNotEqual(first["rows"][0]["ref"], second["rows"][0]["ref"])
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
