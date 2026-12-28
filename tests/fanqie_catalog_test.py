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

    def test_writer_lookup_from_cache_does_not_trigger_refresh(self):
        self.assertIsNone(catalog.writer_book("山水"))
        self.meta.side_effect = lambda key: {"ref":"fanqie:" + key, "author":"山水"}
        self.read()
        self.assertIn(catalog.writer_book("山水"), ["fanqie:" + key for key in ids(0)])
        self.assertIsNone(catalog.writer_book("山"))
        self.assertEqual(self.pages.call_count, 3)

    def test_local_only_and_excluded_before_metadata(self):
        self.assertEqual(self.read(cacheOnly=True)["rows"], [])
        self.pages.assert_not_called()
        result = self.read(excluded=["fanqie:" + ids(0)[0]])
        self.assertEqual(len(result["rows"]), 19)
        self.assertEqual(self.meta.call_count, 19)
        self.assertEqual(result, self.read(cacheOnly=True))

    def test_other_window_reads_committed_books_without_waiting_for_refresh(self):
        original = self.read()
        with patch.object(catalog, "LOCK") as lock:
            self.assertEqual(self.read(.1, cacheOnly=True), original)
            lock.__enter__.assert_not_called()
        expired = self.read(7, cacheOnly=True)
        self.assertFalse(expired["rows"])
        self.assertLessEqual(expired["refreshAt"], self.clock.return_value*1000)
        self.assertEqual(self.pages.call_count, 3)

    def test_retire_decided_candidates_before_others(self):
        self.read()
        self.pages.return_value = ids(20)
        decided = "fanqie:" + ids(19)[0]
        with patch.object(catalog, "POOL_LIMIT", 39):
            result = self.read(more=True, excluded=[decided])
        self.assertEqual(len(result["rows"]), 39)
        self.assertNotIn(decided, [row["ref"] for row in result["rows"]])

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

    def test_time_order_before_screening_and_score_ties(self):
        keys = ids(0, 5)
        books = [{"book_id": key, "last_chapter_time": timestamp}
                 for key, timestamp in zip(keys, [None, "999", "1000", "999", "bad"])]
        with patch.object(catalog.source, "api_data", return_value={"book_list": books}):
            self.assertEqual(library_page({}), [keys[2], keys[1], keys[3], keys[0], keys[4]])
        records = [(key, {"rating": "8.8"}) for key in ids(0, 32)]
        self.assertEqual(catalog.select_books(records, False), records[:20])
        self.assertEqual(catalog.select_books(records, True), records[:20])

    def test_high_scores_outside_first_twenty_and_fresh_slots(self):
        keys = ids(0, 40)
        self.pages.return_value = keys
        ratings = dict(zip(keys, [""] * 10 + ["7.1"] * 4 + ["8.8"] * 15 + ["10.0"] * 11))
        self.meta.side_effect = lambda key: {"ref": "fanqie:" + key, "rating": ratings[key]}
        chosen = self.read()["rows"]
        self.assertEqual(self.meta.call_count, 30)
        self.assertEqual({r["ref"] for r in chosen}, {"fanqie:" + key for key in keys[:4]+keys[14:30]})
        # The ten screened-out IDs aren't repeatedly queried or treated as admitted.
        self.assertEqual(len(self.read(more=True)["rows"]), 30)
        self.assertEqual(self.meta.call_count, 40)
        self.assertEqual(len(self.read(.25)["rows"]), 40)
        self.assertEqual(self.meta.call_count, 50)

    def test_premium_uses_larger_window_and_numeric_ratings(self):
        keys = ids(0, 45)
        self.pages.return_value = keys
        ratings = dict(zip(keys, ["8.0", "", "11", "9分"] * 5 + ["9.1"] * 19 + ["10"] * 6))
        self.meta.side_effect = lambda key: {"ref": "fanqie:" + key, "rating": ratings[key]}
        chosen = self.read(premium=True)["rows"]
        self.assertEqual(self.meta.call_count, 40)
        self.assertEqual({r["ref"] for r in chosen}, {"fanqie:" + key for key in keys[20:40]})

    def test_partial_failures_do_not_admit_too_many_returning_books(self):
        self.read()
        fresh = ids(30)
        self.pages.return_value = ids(0) + fresh
        self.meta.side_effect = lambda key: None if key in fresh[-2:] else {"ref": "fanqie:" + key, "rating": "9.9"}
        chosen = self.read(100)["rows"]
        self.assertEqual({r["ref"] for r in chosen}, {"fanqie:" + key for key in fresh[:-2]})

    def test_category_array_without_loosening_other_endpoints(self):
        with patch.object(catalog.source, "fetch") as fetch:
            fetch.return_value.json.return_value = {"code": 0, "data": [
                {"name": "宇宙", "label": "主分类", "category_id": 18},
                {"name": "标签", "label": "子分类", "category_id": 7}, None]}
            self.assertEqual(catalog.categories(1), [("宇宙", 18)])
            with self.assertRaises(ValueError):
                catalog.source.api_data("https://example.invalid", {})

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
