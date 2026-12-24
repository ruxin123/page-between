import hashlib
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import MagicMock, patch

import arxiv_source as source
import book_source
import server


FEED = b"""<feed xmlns="http://www.w3.org/2005/Atom" xmlns:os="http://a9.com/-/spec/opensearch/1.1/">
  <os:totalResults>21</os:totalResults>
  <entry><id>http://arxiv.org/abs/1706.03762v7</id><title>Test &amp; Title</title>
  <published>2017-06-12T17:57:34Z</published><author><name>Test Author</name></author>
  <summary>First line
  and second.</summary><category term="cs.CL"/><category term="cs.LG"/></entry></feed>"""
REF = "arxiv:1706.03762v7"


class Arxiv(unittest.TestCase):
    def setUp(self):
        source._cache.clear()
        self.addCleanup(source._cache.clear)
        self.start_patch = patch.object(source, "_next_request", 0)
        self.start_patch.start()
        self.addCleanup(self.start_patch.stop)

    def test_identifiers_and_links(self):
        for text, expected in [
            ("https://arxiv.org/pdf/1706.03762v7.pdf#page=1", "1706.03762v7"),
            ("arXiv: 1706.03762", "1706.03762"),
            ("https://doi.org/10.48550/arXiv.1706.03762", "1706.03762"),
            ("arxiv.org/abs/hep-th/9901001", "hep-th/9901001"),
            ("https://arxiv.org/html/2406.12345v1?x=1", "2406.12345v1"),
        ]:
            self.assertEqual(source.identifier(text), expected)
        for ref in ["arxiv:../passwd", "arxiv:https://example.org/", "arxiv:1713.03762", REF + "/../../foo"]:
            with self.assertRaises(ValueError):
                book_source.call({"operation": "details", "ref": ref})
        for args in [dict(cursor="bad"), dict(category="cs.AI OR all"), dict(field=[]), dict(text="http://example.org")]:
            with self.assertRaises(ValueError):
                source.search(**args)

    def test_atom_query_pagination_and_cache(self):
        with patch.object(source.requests, "get") as request:
            request.return_value.content = FEED
            result = book_source.call({"operation": "search", "provider": "arxiv", "query": "test",
                                       "field": "title", "category": "cs.LG", "sort": "latest"})
            self.assertEqual(result["next_cursor"], "atom:10")
            params = request.call_args.kwargs["params"]
            self.assertEqual(params["search_query"], 'ti:"test" AND cat:cs.LG')
            self.assertEqual(params["sortBy"], "submittedDate")
            paper = book_source.call({"operation": "details", "ref": REF})
            self.assertEqual(paper["categories"], ["cs.CL", "cs.LG"])
            self.assertEqual(paper["description"], "First line and second.")
            self.assertEqual(paper["title"], "Test & Title")
            request.assert_called_once()
            with patch.object(source.time, "sleep") as sleep:
                source.search("1706.03762")
                sleep.assert_called_once()
            self.assertEqual(request.call_args.kwargs["params"], {"id_list": "1706.03762"})

    def test_doi_fallback_stays_on_same_index(self):
        record = {"id": "10.48550/arxiv.1706.03762", "attributes": {
            "titles": [{"title": "Example"}], "creators": [{"name": "Author"}],
            "subjects": [{"subjectScheme": "arXiv", "subject": "Example (cs.AI)"}],
            "dates": [{"dateType": "Submitted", "date": "2017-06-12"}],
        }}
        with patch.object(source, "atom", side_effect=source.requests.Timeout) as atom, patch.object(source.requests, "get") as request:
            request.return_value.json.return_value = {"data": [record, {"id": "10.1234/other"}], "meta": {"total": 15}}
            result = source.search("Example")
            self.assertEqual(result["next_cursor"], "doi:10")
            self.assertEqual([p["ref"] for p in result["rows"]], ["arxiv:1706.03762"])
            self.assertEqual(result["rows"][0]["categories"], ["cs.AI"])
            self.assertIsNone(source.search("Example", "doi:10")["next_cursor"])
            self.assertEqual(request.call_args.kwargs["params"]["page[number]"], 2)
            atom.assert_called_once()

    def test_download_uses_canonical_url_and_checks_pdf(self):
        paper = source.parse_feed(FEED)[0][0]
        with tempfile.TemporaryDirectory() as tmp, patch.object(source, "details", return_value=paper), patch.object(source.requests, "get") as request:
            response = request.return_value.__enter__.return_value
            response.status_code = 200
            response.iter_content.return_value = [b"<html>not a PDF"]
            with self.assertRaisesRegex(ValueError, "PDF"):
                book_source.acquire(REF, Path(tmp) / "bad")
            self.assertEqual(request.call_args.args[0], "https://arxiv.org/pdf/1706.03762v7")
            self.assertFalse(request.call_args.kwargs["allow_redirects"])

    def test_pdf_import_metadata_and_duplicate_preserve_manual_move(self):
        pdf = b"%PDF-1.6\n"
        response = MagicMock(status_code=200)
        response.iter_content.return_value = [pdf]
        imported = {"id": "doc", "parseEnabled": False, "sourceHash": hashlib.sha256(pdf).hexdigest()}
        with (
            tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(1) as worker,
            patch.object(server, "SOURCE_TASKS", {}), patch.object(server, "SOURCE_WORKERS", worker),
            patch.object(server, "DATA", Path(tmp)), patch.object(server, "BOOK_ROOT", Path(tmp) / "books"),
            patch.object(server, "import_book", return_value=imported) as importer,
            patch.object(book_source, "DOWNLOADS", Path(tmp) / "tmp"),
            patch.object(source, "details", return_value=source.parse_feed(FEED)[0][0]),
            patch.object(source.requests, "get") as request,
        ):
            request.return_value.__enter__.return_value = response
            for duplicate in (False, True):
                task = server.source_download({"ref": REF, "parse": False})
                worker.submit(lambda: None).result(3)
                task = server.SOURCE_TASKS[task["id"]]
                self.assertEqual(task["status"], "ready", task)
                self.assertEqual(task["duplicate"], duplicate)
                collection = server.library()
                self.assertEqual(collection["books"][0]["author"], "Test Author")
                self.assertEqual(collection["books"][0]["sourceRef"], REF)
                self.assertEqual(importer.call_args.kwargs["title"], "Test & Title")
                papers = next(f for f in collection["folders"] if f["name"] == "论文")
                self.assertEqual(papers["books"], [] if duplicate else ["doc"])
                server.library_folders.change(collection, {"operation": "assign", "book": "doc", "id": ""})
                server.save(server.DATA / "library.json", collection)
            importer.assert_called_once()
