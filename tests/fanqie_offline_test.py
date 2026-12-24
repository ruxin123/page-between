import tempfile
import threading
import time
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

import fanqie_offline as offline

A, B = "7011111111111111111", "7011111111111111112"


def novel(*ids):
    return {"id": "sample", "title": "书", "sourceRef": "fanqie:7011111111111111110",
            "chapters": [{"url": f"/data/books/sample/content/EPUB/c{i}.xhtml"} for i in ids]}


def page(ref, chapter, paragraph, offset, count):
    # Source order differs from like order, and two pages overlap.
    ids = ["a", "b"] if not offset else ["b", "c", "d"]
    rows = [{"id": i, "likes": ord(i), "images": [], "replies": []} for i in ids]
    return {"count": 4, "next": None if offset else 2, "quote": "原文", "rows": rows}


class OfflineCommentsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        files = root / "sample/content/EPUB"
        files.mkdir(parents=True)
        for i in [A, B]:
            (files / f"c{i}.xhtml").write_text("<html><body><p>原文</p><p>无段评</p></body></html>")
        for name, value in dict(BOOK_ROOT=root, SETTINGS=root/"settings.json", JOBS={}, ERRORS={}, PAUSED=set()).items():
            self.enterContext(patch.object(offline, name, value))
        self.index = self.enterContext(patch.object(offline.source, "discussion_index", return_value={0, 10000}))
        self.fetch = self.enterContext(patch.object(offline.source, "comments", side_effect=page))
        self.addCleanup(self.wait)

    def wait(self):
        until = time.monotonic() + 5
        while offline.JOBS and time.monotonic() < until:
            time.sleep(.01)
        self.assertFalse(offline.JOBS)

    def test_snapshot_order_pagination_and_offline_settings(self):
        book = novel(A)
        offline.configure({"download": 3})
        offline.enqueue(book)
        self.wait()
        self.assertEqual(self.fetch.call_count, 4)
        offline.configure({"display": 1, "download": 10, "showCount": False})
        self.fetch.reset_mock()
        self.index.reset_mock()
        offline.start(book)
        offline.enqueue(book, fill=True)
        self.wait()
        summary = offline.read(book, {"chapter": A})
        self.assertEqual(summary["marks"], {"0": {"quote": "原文", "count": 4}})
        self.assertFalse(summary["showCount"])
        for position in [None, 0]:
            saved = offline.read(book, {"chapter": A, "paragraph": position})
            self.assertEqual(saved["saved"], 3)
            self.assertEqual([c["id"] for c in saved["rows"]], ["a"])
        offline.configure({"display": 20})
        saved = offline.read(book, {"chapter": A, "paragraph": 0})
        self.assertEqual([c["id"] for c in saved["rows"]], ["a", "b", "c"])
        self.index.assert_not_called()
        self.fetch.assert_not_called()

    def test_updates_leave_old_missing_threads_alone_until_explicit_fill(self):
        def partial(*args):
            if args[2] == 0:
                raise ValueError("offline")
            return page(*args)
        self.fetch.side_effect = partial
        offline.enqueue(novel(A))
        self.wait()
        self.assertEqual(offline.progress(novel(A))["done"], 0)
        self.fetch.side_effect = page
        self.fetch.reset_mock()
        book = novel(A, B)
        offline.enqueue(book, 1)
        self.wait()
        self.assertEqual({call.args[1] for call in self.fetch.call_args_list}, {B})
        self.assertEqual(offline.progress(book)["done"], 1)
        self.fetch.reset_mock()
        offline.enqueue(book, fill=True)
        self.wait()
        self.assertEqual({call.args[1:3] for call in self.fetch.call_args_list}, {(A, 0)})
        self.assertEqual(offline.progress(book)["done"], 2)

    def test_pause_survives_restart_and_does_not_trigger_read_downloads(self):
        book = novel(A)
        gate = threading.Event()
        started = threading.Event()
        def block(*args):
            started.set()
            gate.wait(2)
            return {0}
        self.index.side_effect = block
        offline.enqueue(book)
        self.assertTrue(started.wait(2))
        self.assertTrue(offline.read(book, {"chapter": A})["pending"])
        offline.pause(book["id"])
        gate.set()
        self.wait()
        offline.start(book)
        self.assertFalse(offline.read(book, {"chapter": A})["pending"])
        self.fetch.assert_not_called()
        self.index.assert_called_once()

    def test_disabled_and_invalid_settings(self):
        for bad in [{"download": -1}, {"display": 0}, {"download": True}, {"showCount": 42}]:
            with self.assertRaises(ValueError):
                offline.configure(bad)
        offline.configure({"download": 0})
        offline.enqueue(novel(A))
        self.assertFalse(offline.database("sample").exists())
        self.assertFalse(offline.read(novel(A), {"chapter": A})["pending"])
        self.index.assert_not_called()

    def test_attachments_are_local_including_replies(self):
        pic = BytesIO()
        Image.new("RGB", (8, 8)).save(pic, format="PNG")
        def attachments(*args):
            data = page(*args)
            data["rows"][0].update(images=["one"], replies=[{"images": ["two"]}])
            return data
        self.fetch.side_effect = attachments
        with patch.object(offline.source, "cover_image", return_value=("image/png", pic.getvalue())):
            offline.enqueue(novel(A))
            self.wait()
        row = offline.read(novel(A), {"chapter": A, "paragraph": 0})["rows"][0]
        for item in [row, *row["replies"]]:
            self.assertTrue(item["images"][0].startswith("data:image/jpeg;base64,"))
