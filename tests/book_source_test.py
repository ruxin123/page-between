import json
import sys
import tempfile
import time
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import book_source as source


class BookSource(unittest.TestCase):
    def test_logout_removes_password_and_legacy_reference(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(source, "SETTINGS", Path(folder) / "settings.json"), patch.object(source.CLIENT, "close") as close:
            source.save(source.SETTINGS, {"email": "reader@example.invalid", "password": "old-secret", "keyRef": "legacy"})
            result = source.configure({"removePassword": True})
            self.assertEqual(source.configuration(), {})
            self.assertEqual(result["email"], "")
            self.assertFalse(result["hasPassword"])
            close.assert_called_once()

    def test_known_oversize_is_rejected_before_requesting_download(self):
        for size in [200.01, "201"]:
            with tempfile.TemporaryDirectory() as directory, patch.object(source.CLIENT, "call", return_value={"format": "pdf", "size_mb": size}) as call:
                destination = Path(directory) / "download"
                with self.assertRaisesRegex(ValueError, "200 MB"):
                    source.acquire("original-ref", destination)
                self.assertFalse(destination.exists())
                self.assertEqual(call.call_count, 1)

    def test_unsupported_edition_is_rejected_before_download(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(source.CLIENT, "call", return_value={"format":"djvu"}) as call:
            destination = Path(directory)/"download"
            with self.assertRaises(ValueError): source.acquire("original-ref", destination)
            self.assertFalse(destination.exists())
            self.assertEqual(call.call_args.args[0], "get_book")
            self.assertEqual(call.call_count, 1)
    def test_parallel_downloads_queue_deduplicate_and_resume_independently(self):
        import server
        from concurrent.futures import ThreadPoolExecutor

        refs = [f"fanqie:{1000000000000000000 + n}" for n in range(4)]
        started = {ref: threading.Event() for ref in refs}
        release = {ref: threading.Event() for ref in refs}
        seen = []

        def acquire(ref, folder, *, progress, checkpoint):
            partial = checkpoint["folder"] / "saved.json"
            seen.append((ref, source.load(partial, None)))
            source.save(partial, ref)
            progress(refs.index(ref) + 1, 10)
            started[ref].set()
            release[ref].wait(5)
            raise ValueError("中断")

        def wait_for_error(task):
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                if server.SOURCE_TASKS[task["id"]]["status"] == "error":
                    return
                time.sleep(.01)
            self.fail("download did not complete")

        with (
            patch.object(server, "SOURCE_TASKS", {}),
            tempfile.TemporaryDirectory() as tmp,
            patch.object(server, "SOURCE_PARTIALS", Path(tmp)),
            patch.object(server, "library", return_value={"books": []}),
            patch.object(source, "acquire", side_effect=acquire),
            ThreadPoolExecutor(max_workers=3) as workers,
            patch.object(server, "SOURCE_WORKERS", workers),
        ):
            try:
                tasks = [server.source_download({"ref": ref}) for ref in refs]
                for index, ref in enumerate(refs[:3]):
                    self.assertTrue(started[ref].wait(3))
                    current = server.source_download({"ref": ref})
                    self.assertEqual(current["id"], tasks[index]["id"])
                    self.assertEqual(current["progress"]["done"], index + 1)
                self.assertEqual(tasks[3]["status"], "queued")
                self.assertFalse(started[refs[3]].is_set())
                release[refs[1]].set()
                self.assertTrue(started[refs[3]].wait(3))
                wait_for_error(tasks[1])
                retry = server.source_download({"ref": refs[1]})
                self.assertNotEqual(tasks[1]["id"], retry["id"])
            finally:
                for gate in release.values():
                    gate.set()
            for task in tasks + [retry]:
                wait_for_error(task)
            self.assertEqual(len(seen), 5)
            self.assertEqual(seen[-1], (refs[1], refs[1]))
            for ref in refs:
                self.assertEqual(source.load(Path(tmp) / ref.split(":")[1] / "saved.json", None), ref)

    def test_download_import_deduplicates_and_removes_temporary_files(self):
        import server
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); collection = {"books":[], "jobs":[]}
            def acquire(ref, destination, *, progress=None, checkpoint=None):
                destination.mkdir(parents=True)
                path = destination/"original.txt"; path.write_text("original fixture")
                return path
            def imported(path, enabled):
                import hashlib
                return {"id":"original", "type":"txt", "parseEnabled":False, "sourceHash":hashlib.sha256(path.read_bytes()).hexdigest()}
            with patch.object(source,"DOWNLOADS", root/"downloads"), patch.object(source,"acquire",side_effect=acquire), patch.object(server,"library",return_value=collection), patch.object(server,"DATA",root), patch.object(server,"save"), patch.object(server,"import_book",side_effect=imported) as importer, patch.object(server,"SOURCE_TASKS",{}):
                for duplicate in (False, True):
                    task = server.source_download({"ref":"chosen-edition", "parse":False})
                    deadline = time.monotonic()+3
                    while time.monotonic()<deadline:
                        task = server.SOURCE_TASKS[task["id"]]
                        if task["status"] in {"ready","error"} and not (source.DOWNLOADS/task["id"]).exists(): break
                        time.sleep(.01)
                    self.assertEqual(task["status"], "ready", task)
                    self.assertEqual(task["duplicate"], duplicate)
                    self.assertFalse((source.DOWNLOADS/task["id"]).exists())
                self.assertEqual(importer.call_count, 1)
                self.assertEqual(len(collection["books"]), 1)
                self.assertEqual(next(f for f in collection["folders"] if f["name"] == "书籍")["books"], ["original"])

    def test_search_uses_zlibrary_and_cursor_is_exclusive(self):
        with patch.object(source.CLIENT, "call", return_value={"rows":[]}) as call:
            source.call({"operation":"search", "query":"original", "format":"epub"})
            self.assertEqual(call.call_args.args, ("search", {"query":"original", "sources":["zlibrary"], "limit":20, "formats":["epub"]}))
            source.call({"operation":"search", "cursor":"next", "query":"ignored"})
            self.assertEqual(call.call_args.args, ("search", {"cursor":"next"}))
            with self.assertRaises(ValueError):
                source.call({"operation":"search", "query":"original", "format":"exe"})
            source.call({"operation":"search", "author":"Original Author", "language":"english", "exact":True})
            self.assertEqual(call.call_args.args, ("search", {"sources":["zlibrary"], "limit":20, "author":"Original Author", "languages":["english"], "exact":True}))
            for payload in [{"query":""}, {"query":"original", "language":"invalid"}, {"query":"original", "exact":"false"}]:
                with self.assertRaises(ValueError): source.call({"operation":"search", **payload})

    def test_connection_check_verifies_catalogue_search(self):
        with patch.object(source.CLIENT, "call", return_value={"rows": []}) as call:
            self.assertEqual(source.call({"operation": "test"}), {"ok": True})
            call.assert_called_once_with("search", {"query": "Pride and Prejudice", "sources": ["zlibrary"], "limit": 1})

    def test_provider_error_during_search_does_not_suggest_changing_edition(self):
        client = source.MCPClient()
        with patch.object(client, "connect"), patch.object(client, "_request") as request:
            request.return_value = {"isError": True, "structuredContent": {"error": {"code": "provider_error"}}}
            with self.assertRaisesRegex(ValueError, "搜索接口暂不可用"):
                client.call("search", {})
            request.return_value["structuredContent"]["error"]["code"] = "auth_failed"
            with self.assertRaisesRegex(ValueError, "请检查账号密码"):
                client.call("search", {})

    def test_password_file_and_account_change_requires_password(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(source, "SETTINGS", Path(folder)/"settings.json"), patch.object(source.service_settings, "legacy_key") as legacy_key, patch.object(source.CLIENT, "close"):
            result = source.configure({"email":"reader@example.invalid", "password":"private-value"})
            self.assertTrue(result["hasPassword"])
            self.assertIn("private-value", source.SETTINGS.read_text())
            self.assertNotIn("private-value", json.dumps(result))
            self.assertEqual(source.SETTINGS.stat().st_mode & 0o777, 0o600)
            source.configure({"email":"reader@example.invalid", "password":""})
            legacy_key.assert_not_called()
            with self.assertRaises(ValueError):
                source.configure({"email":"other@example.invalid", "password":""})
            with self.assertRaises(ValueError):
                source.configure({"email":"", "password":"private-value"})

    def test_old_password_migrates_once_and_failed_save_preserves_file(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(source, "SETTINGS", Path(folder)/"settings.json"), patch.object(source.service_settings, "legacy_key", return_value="old-password") as legacy, patch.object(source.CLIENT, "close"):
            source.save(source.SETTINGS, {"email": "reader@example.invalid", "keyRef": "book-source:" + "a" * 32})
            self.assertEqual(source.configuration()["password"], "old-password")
            self.assertNotIn("keyRef", source.configuration())
            self.assertEqual(legacy.call_count, 1)
            previous = source.SETTINGS.read_bytes()
            with patch.object(source, "save", side_effect=OSError("disk full")):
                with self.assertRaisesRegex(ValueError, "未保存"):
                    source.configure({"email": "reader@example.invalid", "password": "replacement"})
            self.assertEqual(source.SETTINGS.read_bytes(), previous)

    def test_acquire_refuses_outside_path_and_keeps_download_inside_owned_folder(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            outside = base/"outside.txt"; outside.write_text("outside")
            with patch.object(source.CLIENT, "call", side_effect=lambda name,args: {"format":"txt"} if name == "get_book" else {"path":str(outside)}):
                with self.assertRaises(ValueError): source.acquire("row-ref", base/"download")
            def download(name, args):
                if name == "get_book": return {"format":"txt"}
                path = Path(args["output_dir"])/"original.txt"; path.write_text("original")
                return {"path":str(path)}
            with patch.object(source.CLIENT, "call", side_effect=download):
                self.assertEqual(source.acquire("row-ref", base/"valid").read_text(), "original")

    def test_stdio_initialization_and_multiple_calls_share_one_process(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root/"dist").mkdir(); (root/"dist/index.js").touch(); (root/"node").touch()
            script = root/"fake.py"
            script.write_text('''import json,sys
for line in sys.stdin:
 value=json.loads(line)
 if "id" not in value: continue
 method=value["method"]
 if method=="initialize": result={"protocolVersion":"2025-11-25"}
 elif method=="tools/list": result={"tools":[{"name":name} for name in ["search","get_book","download","get_limits"]]}
 else: result={"structuredContent":{"ref":"same-process", "argument":value["params"]["arguments"]}}
 print(json.dumps({"jsonrpc":"2.0","id":value["id"],"result":result}),flush=True)
''')
            original = source.subprocess.Popen
            def start(command, **kwargs): return original([sys.executable, str(script)], **kwargs)
            client = source.MCPClient()
            with patch.object(source,"RUNTIME",root), patch.object(source,"SETTINGS",root/"settings.json"), patch.object(source,"DOWNLOADS",root/"downloads"), patch.object(source.subprocess,"Popen",side_effect=start) as spawn:
                try:
                    self.assertEqual(client.call("search", {"query":"book"})["ref"], "same-process")
                    self.assertEqual(client.call("get_book", {"ref":"same-process"})["argument"], {"ref":"same-process"})
                    self.assertEqual(spawn.call_count, 1)
                    (root/"settings.json").write_text(json.dumps({"email":"updated@example.invalid"}))
                    self.assertEqual(client.call("get_limits", {})["ref"], "same-process")
                    self.assertEqual(spawn.call_count, 2)
                finally: client.close()


if __name__ == "__main__": unittest.main()
