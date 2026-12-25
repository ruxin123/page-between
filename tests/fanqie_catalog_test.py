import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import book_source
from fanqie_catalog import library_page, metadata
import fanqie_catalog as catalog

DAY = catalog.DAY
START = DAY * 20000


def ids(first, count=20):
    return [str(7000000000000000000 + i) for i in range(first, first + count)]


class RollingCatalog(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.clock = self.enterContext(patch.object(catalog.time, "time", return_value=START))
        self.enterContext(patch.object(catalog, "DATABASE", Path(tmp.name) / "feed.sqlite"))
        self.enterContext(patch.object(catalog, "category_index", return_value=[("科幻末世", 8), ("历史", 3)]))
        self.pages = self.enterContext(patch.object(catalog, "library_page", return_value=ids(0)))
        self.meta = self.enterContext(patch.object(catalog, "metadata", side_effect=lambda i: {
            "ref": "fanqie:" + i, "rating": "8.5", "title": "示例" + i
        }))

    def read(self, days=0, **options):
        self.clock.return_value = START + int(days * DAY)
        return book_source.call(dict(operation="catalog", provider="fanqie", topics=["科幻末世"], **options))

    def test_refresh_and_hard_expiry_including_never_shown_books(self):
        first = self.read()
        self.assertEqual(len(first["rows"]), 20)
        self.assertEqual(first["refreshAt"], (START + 21600) * 1000)
        self.assertEqual(first, self.read(0.24, premium=True))
        self.assertEqual(self.pages.call_count, 3)
        self.pages.return_value = ids(10)
        second = self.read(0.25)
        self.assertEqual(len(second["rows"]), 30)
        self.assertEqual(30, self.meta.call_count)
        self.assertEqual(len(self.read(3)["rows"]), 26)
        old = {row["ref"] for row in first["rows"]}
        self.assertFalse(old.intersection(row["ref"] for row in self.read(7)["rows"]))
        self.pages.return_value = ids(0) + ids(100)
        after = self.read(60)["rows"]
        self.assertEqual(len(after), 20)
        self.assertFalse(old.intersection(row["ref"] for row in after))

    def test_time_jump_and_limited_reentry(self):
        old = {r["ref"] for r in self.read()["rows"]}
        self.pages.return_value = ids(0) + ids(25)
        other = self.read(60)["rows"]
        self.assertTrue(old.isdisjoint(row["ref"] for row in other))
        self.pages.return_value = ids(0) + ids(50)
        later = self.read(100)["rows"]
        self.assertEqual(len(old.intersection(r["ref"] for r in later)), 1)
        self.assertLessEqual(1 / len(later), .05)
        self.pages.return_value = ids(0) + ids(80, 8)
        self.assertEqual(len(self.read(210)["rows"]), 8)

    def test_no_stale_fallback_after_outage(self):
        first = self.read()
        self.pages.return_value = None
        self.assertEqual(self.read(1)["rows"], first["rows"])
        with self.assertRaises(ValueError):
            self.read(60)
        self.pages.return_value = ids(0)
        self.assertEqual(self.read(60)["rows"], [])

    def test_newest_library_filters_and_actual_score(self):
        with patch.object(catalog.source, "api_data", return_value={"book_list": [
                {"book_id": ids(0)[0]}, {"book_id": "bad"}]}) as api:
            for premium in (False, True):
                queries = catalog.queries(["科幻末世"], 8, 0, premium)
                self.assertEqual({q["gender"] for q in queries}, {0, 1})
                self.assertEqual(queries[2]["category_id"], 8)
                self.assertEqual(library_page(queries[0]), ids(0, 1))
                url, params = api.call_args.args
                self.assertIn("/library/book_list/", url)
                self.assertEqual(params["sort"], 1)
                self.assertEqual(params["page_index"], 0)
        for value, expected in [("8.0", "8.0"), ("8.1", "8.1"), ("0.0", ""), (None, "")]:
            with patch.object(catalog.source, "share_metadata", return_value={
                    "title": "作品", "author": {"name":"作者"}, "score": value, "category_tags":["科幻末世"]}):
                row = metadata(ids(0)[0])
                self.assertEqual(row["category"], "科幻末世")
                self.assertEqual(row["rating"], expected)
