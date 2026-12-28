"""Loopback-only library, import, OCR and shared reading state for the prototype."""

import argparse
import hashlib
import hmac
from collections import defaultdict
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import sys
import uuid
import tempfile
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie, CookieError
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from book_import import (
    ROOT,
    BOOK_ROOT,
    SUPPORTED,
    defaults,
    import_book,
    epub_metadata,
    extract_zip,
    text_metadata,
    flatten_toc,
    url_for,
    path_for,
    pdf_metadata,
)
from pdf_enhancement import build_contents, recognize, page_enrichment, apply_enrichment, page_offset_patch
from pdf_selection import align_spans
from pdf_preparation import PDFPreparation

from paths import DATA, RUNTIME, DEMO, APP_MODE, DATA_PREFIX, CACHE
from storage import load, save
import ai_tutor
import library_folders
import translation
from cache_policy import EXPORT_NAME, discard_export, prune_exports
import service_settings
import mineru_api
import book_index
import book_recap
import book_semantic
import epub_export
import text_export
import library_data
import library_transfer
import transfer_records
import local_backup
import chapter_edit
import book_source
import fanqie_preferences
import book_margins
import fanqie_source
import fanqie_offline

SOURCE_TASKS = {}
SOURCE_LOCK = threading.Lock()
SOURCE_PARTIALS = DATA.with_name(DATA.name + "-fanqie-downloads")
SOURCE_WORKERS = ThreadPoolExecutor(max_workers=3, thread_name_prefix="book-download")
SOURCE_BUSY = {"queued", "downloading", "importing"}
SOURCE_CAPACITY = 32
BOOK_ARCHIVES = fanqie_offline.ARCHIVES


def publish_fanqie_update(previous, source, *, pending=None):
    original = path_for(previous["originalUrl"])
    root = (BOOK_ROOT / previous["id"]).resolve()
    content = root / "content"
    with tempfile.TemporaryDirectory(prefix=".fanqie-", dir=BOOK_ROOT) as temporary:
        staging = Path(temporary).resolve()
        extract_zip(source, staging / "content")
        metadata = epub_metadata(staging / "content", published_content=content)
        old = previous["chapters"]
        new = metadata["chapters"]
        if (metadata.get("sourceRef") != previous["sourceRef"] or len(new) < len(old)
                or (len(new) == len(old) and not previous.get("sourcePending"))
                or [chapter["url"] for chapter in new[:len(old)]] != [chapter["url"] for chapter in old]):
            raise ValueError("新目录与当前版本不匹配，暂时无法更新。")
        # Keep the existing XHTML files and URLs so saved text anchors remain valid.
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        revision = root / f"fanqie-{digest[:24]}.epub"
        staged_original = staging / "archive.epub"
        shutil.copyfile(source, staged_original)
        with BOOK_ARCHIVES, MUTEX:
            latest = book_for(previous["id"])
            if not latest or latest.get("sourceHash") != previous.get("sourceHash"):
                raise ValueError("书库中的版本已变更，请再试一次。")
            for chapter in new[len(old):]:
                target = path_for(chapter["url"])
                target.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staging / "content" / target.relative_to(content), target)
            for name in ("nav.xhtml", "book.opf"):
                os.replace(staging / "content" / "EPUB" / name, content / "EPUB" / name)
            if metadata.get("cover") and not latest.get("cover"):
                target = path_for(metadata["cover"])
                os.replace(staging / "content" / target.relative_to(content), target)
            os.replace(staged_original, revision)
            updated = update_book(previous["id"], {
                "chapters": old + new[len(old):], "toc": metadata["toc"], "tocSource": metadata["tocSource"],
                "cover": latest.get("cover") or metadata.get("cover"), "sourceSerial": metadata.get("sourceSerial"),
                "originalUrl": url_for(revision), "sourceHash": digest, "sourcePending": pending,
            })
            try:
                if original != revision:
                    original.unlink(missing_ok=True)
            except OSError:
                pass
        if len(new) > len(old):
            fanqie_offline.enqueue(updated, len(old))
        return updated, len(new) - len(old)


def add_fanqie_preview(source, total):
    # Use a stable library ID independent of the changing archive hash.
    book = import_book(source, enabled=False, ident=uuid.uuid4().hex[:24])
    book["sourcePending"] = total
    with MUTEX:
        collection = library()
        library_folders.add_download(collection, book, "fanqie")
        save(BOOK_ROOT / book["id"] / "book.json", book)
        save(DATA / "library.json", collection)
    fanqie_offline.enqueue(book)
    return book


def readable_book(book):
    return {"id": book["id"], "title": book["title"], "readable": len(book["chapters"])}


def restore_source_downloads():
    # Restore controls, not network activity. Recheck the current directory and
    # the contents of each chapter when the reader chooses to resume.
    partial = {
        book["sourceRef"]: book for book in library()["books"]
        if book.get("sourcePending") and book.get("sourceRef") and not book.get("deletedAt")
    }
    for record in SOURCE_PARTIALS.glob("*/task.json"):
        folder = record.parent
        if not fanqie_source.ID.fullmatch(folder.name) or folder.is_symlink():
            continue
        try:
            info = load(record, {})
            ids = info["ids"]
            if not isinstance(ids, list) or not all(
                isinstance(item, str) and fanqie_source.ID.fullmatch(item) for item in ids
            ):
                continue
            done = len(set(ids).intersection(path.stem for path in folder.glob("*.json")))
            if not done:
                continue
            ident = uuid.uuid4().hex
            task = {
                "id": ident, "ref": fanqie_source.PREFIX + folder.name, "status": "paused",
                "title": info["title"], "parse": info.get("parse", False),
                "progress": {"done": done, "total": len(ids)},
            }
            if info.get("bookId"):
                task["bookId"] = info["bookId"]
            elif task["ref"] in partial:
                task["book"] = readable_book(partial[task["ref"]])
            SOURCE_TASKS[ident] = task
        except (OSError, ValueError, KeyError, TypeError):
            continue


def source_download(payload):
    ref = book_source.bounded(payload.get("ref"), 1024)
    enabled = payload.get("parse", True)
    if type(enabled) is not bool:
        raise ValueError("解析选项无效。")
    previous = None
    update_id = payload.get("book")
    if update_id is not None:
        previous = book_for(update_id)
        if not previous or previous.get("sourceRef") != ref or not ref.startswith(fanqie_source.PREFIX):
            raise ValueError("找不到可以更新的番茄小说。")
    title = previous.get("title") if previous else payload.get("title")
    if previous and previous.get("sourcePending"):
        previous = None
        update_id = None
    checkpoint = {}
    if ref.startswith(fanqie_source.PREFIX):
        number = ref.removeprefix(fanqie_source.PREFIX)
        if not fanqie_source.ID.fullmatch(number):
            raise ValueError("番茄作品标识无效。")
        folder = SOURCE_PARTIALS / number
        if folder.is_symlink():
            raise ValueError("下载目录无效。")
        checkpoint = {"folder": folder, "bookId": update_id, "parse": enabled}
    with SOURCE_LOCK:
        for current in SOURCE_TASKS.values():
            if current["ref"] == ref and current["status"] in SOURCE_BUSY:
                if current.get("bookId") == update_id:
                    return dict(current)
                raise ValueError("这本书正在下载或更新。")
        if sum(t["status"] in SOURCE_BUSY for t in SOURCE_TASKS.values()) >= SOURCE_CAPACITY:
            raise ValueError("下载队列已满，请稍后再试。")
        ident = uuid.uuid4().hex
        task = {"id": ident, "ref": ref, "parse": enabled, "status": "queued"}
        if isinstance(title, str) and title.strip():
            task["title"] = title.strip()[:200]
        if previous:
            task["bookId"] = update_id
        SOURCE_TASKS[ident] = task

    def finish(status, **result):
        if status == "ready" and checkpoint.get("folder"):
            shutil.rmtree(checkpoint["folder"], ignore_errors=True)
        with SOURCE_LOCK:
            task.update(status=status, **result)
            # Keep recent results for polling without evicting slow or queued books.
            SOURCE_TASKS[ident] = SOURCE_TASKS.pop(ident)
            finished = [i for i, t in SOURCE_TASKS.items() if t["status"] not in SOURCE_BUSY]
            for old in finished[:-SOURCE_CAPACITY]:
                del SOURCE_TASKS[old]

    def run():
        task["status"] = "downloading"
        folder = book_source.DOWNLOADS / ident
        try:
            def progress(done, total):
                task["progress"] = {"done": done, "total": total}
            if previous:
                source = book_source.acquire(ref, folder, progress=progress, checkpoint=checkpoint, previous=path_for(previous["originalUrl"]))
                task["status"] = "importing"
                book, added = publish_fanqie_update(previous, source) if source else (previous, 0)
                finish(status="ready", book=book, updatedChapters=added)
                return
            preview = None
            if ref.startswith(fanqie_source.PREFIX):
                existing = next((book for book in library()["books"] if book.get("sourceRef") == ref), None)
                if existing:
                    book = set_book_deleted(existing["id"], False) if existing.get("deletedAt") else existing
                    if not book.get("sourcePending"):
                        finish(status="ready", book=book, duplicate=True)
                        return
                    preview = book
                    task["book"] = readable_book(book)
                    checkpoint["published"] = len(book["chapters"])

                def publish(path, total):
                    nonlocal preview
                    if preview is None:
                        preview = add_fanqie_preview(path, total)
                    else:
                        preview, _ = publish_fanqie_update(preview, path, pending=total)
                    task["book"] = readable_book(preview)

                checkpoint["publish"] = publish
            source = book_source.acquire(ref, folder, progress=progress, checkpoint=checkpoint)
            if preview is not None:
                task["status"] = "importing"
                book, _ = publish_fanqie_update(preview, source)
                if enabled:
                    book = update_book(book["id"], {"parseEnabled": True})
                    start_job(book["id"])
                finish(status="ready", book=book, duplicate=False)
                return
            if source.suffix.lower() not in SUPPORTED:
                raise ValueError("页间暂不支持这个下载格式，请选择其他版本。")
            task["status"] = "importing"
            digest = hashlib.sha256(source.read_bytes()).hexdigest()
            with IMPORT_LOCKS[digest]:
                book = next((b for b in library()["books"] if b.get("sourceHash") == digest), None)
                duplicate = book is not None
                if book and book.get("deletedAt"):
                    book = set_book_deleted(book["id"], False)
                if book is None:
                    paper = checkpoint.get("paper")
                    if paper:
                        book = import_book(source, enabled=enabled, title=paper["title"])
                        book.update(sourceRef=ref, author=paper["author"] or book.get("author", ""))
                        save(BOOK_ROOT / book["id"] / "book.json", book)
                    else:
                        book = import_book(source, enabled=enabled)
                    provider = "arxiv" if paper else "fanqie" if ref.startswith(fanqie_source.PREFIX) else "zlibrary"
                    with MUTEX:
                        collection = library()
                        library_folders.add_download(collection, book, provider)
                        save(DATA / "library.json", collection)
                    if provider == "fanqie":
                        fanqie_offline.enqueue(book)
                    if book["parseEnabled"]:
                        start_job(book["id"])
                finish(status="ready", book=book, duplicate=duplicate)
        except (ValueError, OSError) as error:
            finish(status="error", error=str(error) if isinstance(error, ValueError) else "下载导入未完成，请重试。")
        except Exception:
            finish(status="error", error="导入未完成，请选择其他格式或重试。")
        finally:
            shutil.rmtree(folder, ignore_errors=True)
    SOURCE_WORKERS.submit(run)
    return dict(task)

MUTEX = threading.RLock()
WORKERS = ThreadPoolExecutor(max_workers=2)
RUNNING = set()
CANCELS = {}
IMPORT_LOCKS = defaultdict(threading.Lock)
RECOVERY_LOCK = threading.Lock()
SESSION = os.environ.pop("PAGE_BETWEEN_SESSION", "")



def empty_reading_state():
    return {"schema": 2, "revision": 0, "prefs": {}, "positions": {}, "bookmarks": []}

class ReaderServer(ThreadingHTTPServer):
    # ES modules and fonts arrive together when a fresh window opens.
    request_queue_size = 64


def session_matches(value):
    return hmac.compare_digest(value.encode(), SESSION.encode())


def library():
    return load(DATA / "library.json", {"books": [], "jobs": []})


def book_for(ident):
    return next((book for book in library()["books"] if book["id"] == ident and not book.get("deletedAt")), None)


def set_book_deleted(ident, deleted):
    with MUTEX, PDF_PREPARATION.condition:
        book = next((book for book in library()["books"] if book["id"] == ident), None)
        if not book:
            raise ValueError("找不到这本书。")
        if ident in RUNNING:
            raise ValueError("请先暂停文档处理，再删除书籍。")
        if deleted and book.get("type") == "pdf":
            try:
                PDF_PREPARATION.pause(book)
            except (OSError, ValueError):
                pass  # A missing original must not prevent removal from the library.
        updated = update_book(ident, {"deletedAt": time.time() if deleted else None})
        if deleted:
            fanqie_offline.pause(ident)
            for key, control in list(ai_tutor.CANCELLATIONS.items()):
                if control.get("book") == ident:
                    ai_tutor.cancel(key, ident)
            for key, job in list(translation.JOBS.items()):
                if job.get("book") == ident and job.get("status") == "running":
                    translation.cancel(book, key)
        return updated


def same_bookmark_place(left, right, book_types):
    if not left.get("book") or left.get("book") != right.get("book"):
        return False
    a, b = left.get("position"), right.get("position")
    if not isinstance(a, dict) or not isinstance(b, dict):
        return False
    if a.get("resource", "") != b.get("resource", ""):
        return False

    def finite(value):
        return type(value) in (int, float) and math.isfinite(value)

    kind = book_types.get(left["book"])
    if kind == "txt" and finite(a.get("sourceOffset")) and finite(b.get("sourceOffset")):
        return abs(a["sourceOffset"] - b["sourceOffset"]) < 20
    if type(a.get("index")) is not int or a.get("index") != b.get("index"):
        return False
    if kind == "pdf" and finite(a.get("pdfY")) and finite(b.get("pdfY")):
        return abs(a["pdfY"] - b["pdfY"]) < 0.00001
    aa, ba = a.get("anchor"), b.get("anchor")
    if kind != "pdf" and isinstance(aa, dict) and isinstance(ba, dict):
        if not finite(aa.get("charOffset", 0)) or not finite(ba.get("charOffset", 0)):
            return False
        return (
            aa.get("sourceNode", aa.get("index"))
            == ba.get("sourceNode", ba.get("index"))
            and abs(aa.get("charOffset", 0) - ba.get("charOffset", 0)) < 20
        )
    return (
        finite(a.get("top", 0))
        and finite(b.get("top", 0))
        and abs(a.get("top", 0) - b.get("top", 0)) < 80
    )


def update_book(ident, patch):
    with MUTEX:
        data = library()
        book = next(book for book in data["books"] if book["id"] == ident)
        book.update(patch)
        save(BOOK_ROOT / ident / "book.json", book)
        save(DATA / "library.json", data)
        return book


def upgrade_pdf_outlines():
    for book in library()["books"]:
        if (
            book.get("type") != "pdf"
            or book.get("tocSource") != "pdf-outline"
            or book.get("pdfOutlineVersion") == 1
        ):
            continue
        try:
            metadata = pdf_metadata(path_for(book["url"]))
            if metadata["tocSource"] == "pdf-outline":
                update_book(
                    book["id"], {"toc": metadata["toc"], "pdfOutlineVersion": 1}
                )
        except Exception:
            # A damaged file must not prevent the rest of the library from opening.
            print("一本 PDF 的原有目录暂未升级，已有目录保留。", file=sys.stderr)


PDF_PREPARATION = PDFPreparation(book_for)


def document_status(book):
    cloud = mineru_api.progress(book)
    job = next(
        (
            entry
            for entry in library()["jobs"]
            if entry.get("book") == book["id"] and entry.get("kind") == "mineru"
        ),
        None,
    )
    cloud.update(
        status=job.get("status", "idle") if job else "idle",
        phase=job.get("phase", "") if job else "",
        pages=job.get("pages", []) if job else [],
    )
    return {
        "book": book["id"],
        "total": book["pages"],
        "parseEnabled": book["parseEnabled"],
        "local": PDF_PREPARATION.status(book),
        "mineru": cloud,
    }


def start_job(ident, kind="local", pages=None, fresh=False, retry=False):
    with MUTEX:
        if ident in RUNNING:
            return False
        data = library()
        book = next(book for book in data["books"] if book["id"] == ident)
        RUNNING.add(ident)
        cancellation = threading.Event()
        reset_id = (
            fresh if isinstance(fresh, str) else uuid.uuid4().hex if fresh else None
        )
        CANCELS[ident] = cancellation
        note = "准备云端精细解析" if kind == "mineru" else "准备文档解析"
        book.update(
            {"processing": "pending", "processingNote": note, "processingKind": kind}
        )
        job = {
            "id": uuid.uuid4().hex,
            "book": ident,
            "title": book["title"],
            "status": "running",
            "phase": note,
            "kind": kind,
            "pages": pages or [],
            "resetId": reset_id,
            "startedAt": time.time(),
        }
        data["jobs"] = [entry for entry in data["jobs"] if entry.get("book") != ident]
        data["jobs"].insert(0, job)
        data["jobs"] = data["jobs"][:100]
        save(DATA / "library.json", data)
        save(BOOK_ROOT / ident / "book.json", book)

    def phase(text, status="running"):
        with MUTEX:
            data = library()
            entry = next(
                (entry for entry in data["jobs"] if entry["id"] == job["id"]), None
            )
            book = next((book for book in data["books"] if book["id"] == ident), None)
            if (
                kind == "mineru"
                and status == "running"
                and (cancellation.is_set() or not book or not book["parseEnabled"])
            ):
                raise mineru_api.Paused("云解析已暂停，可稍后继续。")
            if book and status in {"ready", "error", "paused"}:
                if not book["parseEnabled"] and book["type"] != "txt":
                    text, status = "已关闭增强解析，保留原书阅读。", "ready"
                book.update(
                    {
                        "processing": "ready" if status == "paused" else status,
                        "processingNote": text,
                    }
                )
                save(BOOK_ROOT / ident / "book.json", book)
            if entry:
                entry.update({"phase": text, "status": status})
            save(DATA / "library.json", data)

    def run():
        try:
            book = book_for(ident)
            if not book["parseEnabled"] and book["type"] != "txt":
                phase("已关闭增强解析", "ready")
                return
            if kind == "mineru":

                def publish(patch):
                    with MUTEX:
                        latest = book_for(ident)
                        if (
                            cancellation.is_set()
                            or not latest
                            or not latest["parseEnabled"]
                        ):
                            raise mineru_api.Paused("云解析已暂停，已完成页保留。")
                        update_book(ident, patch)

                patch = mineru_api.run(
                    book,
                    pages,
                    phase,
                    cancellation,
                    fresh=reset_id or False,
                    publish=publish,
                    retry=retry,
                )
                if book_for(ident)["parseEnabled"] and not cancellation.is_set():
                    update_book(ident, patch)
                phase(patch["processingNote"], "ready")
            elif book["type"] == "pdf":
                patch = build_contents(book, phase)
                with MUTEX:
                    latest = book_for(ident)
                    if latest and latest["parseEnabled"]:
                        if "automaticPageOffset" in patch:
                            offset = latest.get("pageOffset") if latest.get("pageOffsetMode") == "manual" else None
                            patch.update(page_offset_patch({**latest, **patch}, offset))
                        update_book(ident, patch)
                phase(
                    patch.get("processingNote", "原书目录可用；文字在打开页面时准备。"),
                    "ready",
                )
            elif book["type"] == "txt":
                while True:
                    book = book_for(ident)
                    custom = (
                        book.get("customContentsUrl") if book["parseEnabled"] else None
                    )
                    if custom:
                        metadata = chapter_edit.structure(
                            load(path_for(custom), []), custom, True
                        )
                        metadata["language"] = book.get("language", "zh")
                    else:
                        with tempfile.TemporaryDirectory(
                            prefix=".text-", dir=BOOK_ROOT / ident
                        ) as temporary:
                            metadata = text_metadata(
                                BOOK_ROOT
                                / ident
                                / ("original." + book["format"].lower()),
                                Path(temporary),
                                book["parseEnabled"],
                            )
                            target = (
                                BOOK_ROOT
                                / ident
                                / ("text-" + uuid.uuid4().hex + ".json")
                            )
                            (Path(temporary) / "text.json").replace(target)
                            metadata["contentUrl"] = url_for(target)
                        metadata["manualContents"] = False
                    with MUTEX:
                        if book_for(ident)["parseEnabled"] != book["parseEnabled"]:
                            continue
                        update_book(
                            ident,
                            {
                                key: metadata[key]
                                for key in [
                                    "chapters",
                                    "toc",
                                    "contentUrl",
                                    "tocSource",
                                    "language",
                                ]
                            }
                            | {
                                "processing": "ready",
                                "manualContents": metadata["manualContents"],
                                "lastRenderedContentUrl": book["contentUrl"],
                                "structureRevision": uuid.uuid4().hex,
                            },
                        )
                        break
                chapter_edit.cleanup(book_for(ident))
                phase("章节索引已更新。", "ready")
            else:
                # Additional structure is derived without changing EPUB documents or native navigation.
                index = [
                    {
                        "title": entry["title"],
                        "index": entry.get("index"),
                        "fragment": entry.get("fragment", ""),
                    }
                    for entry in flatten_toc(book.get("toc", []))
                ]
                save(BOOK_ROOT / ident / "structure-index.json", index)
                update_book(
                    ident,
                    {
                        "processing": "ready",
                        "structureIndexUrl": url_for(
                            BOOK_ROOT / ident / "structure-index.json"
                        ),
                    },
                )
                phase("附加结构索引已准备；原书排版保留。", "ready")
        except mineru_api.Paused as error:
            phase(str(error), "paused")
        except Exception as error:
            phase(str(error), "error")
        finally:
            with MUTEX:
                RUNNING.discard(ident)
                CANCELS.pop(ident, None)

    WORKERS.submit(run)
    return True


def build_native():
    if (
        getattr(sys, "frozen", False)
        or sys.platform != "darwin"
        or not shutil.which("swiftc")
    ):
        return
    RUNTIME.mkdir(parents=True, exist_ok=True)
    outputs = [
        (ROOT / "native/OCR.swift", RUNTIME / "ocr-page"),
        (ROOT / "native/Secrets.swift", RUNTIME / "service-secrets"),
        (ROOT / "native/SearchEmbedding.swift", RUNTIME / "search-embedding"),
    ]
    palm_bundle = RUNTIME / "页间掌上阅读.app"
    palm_binary = palm_bundle / "Contents/MacOS/page-between-palm"
    if (ROOT / "native/Palm.swift").exists():
        outputs.append((ROOT / "native/Palm.swift", palm_binary))
        import plistlib

        palm_binary.parent.mkdir(parents=True, exist_ok=True)
        (palm_bundle / "Contents/Info.plist").write_bytes(
            plistlib.dumps(
                {
                    "CFBundleIdentifier": "local.pagebetween.palm"
                    + (".demo" if DEMO else ""),
                    "CFBundleName": "页间掌上阅读" + ("演示" if DEMO else ""),
                    "CFBundleDisplayName": "页间掌上阅读" + ("演示" if DEMO else ""),
                    "CFBundleExecutable": "page-between-palm",
                    "CFBundlePackageType": "APPL",
                    "LSUIElement": True,
                    "NSHighResolutionCapable": True,
                }
            )
        )
    for source, binary in outputs:
        if not binary.exists() or source.stat().st_mtime > binary.stat().st_mtime:
            binary.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                ["swiftc", "-O", "-swift-version", "5"]
                + (
                    ["-D", "PALM_STANDALONE", "-parse-as-library"]
                    if source.name == "Palm.swift"
                    else []
                )
                + [str(source), "-o", str(binary)],
                check=True,
            )


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        if SESSION and session_matches(self.headers.get("X-Page-Between-Session", "")):
            self.send_header(
                "Set-Cookie",
                "pb_session=" + SESSION + "; HttpOnly; SameSite=Strict; Path=/",
            )
        self.send_header(
            "Cache-Control",
            "public, max-age=31536000, immutable"
            if urlsplit(self.path).path.startswith(
                ("/assets/fonts/", "/assets/vendor/")
            )
            else "no-store",
        )
        self.send_header("X-Content-Type-Options", "nosniff")
        if urlsplit(self.path).path.startswith(DATA_PREFIX + "/books/"):
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self' data: blob:; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; form-action 'none'; base-uri 'self'",
            )
        super().end_headers()

    def log_message(self, format, *arguments):
        if not self.path.startswith(("/api/state", "/api/library-version")):
            super().log_message(format, *arguments)

    def translate_path(self, path):
        if urlsplit(path).path.startswith(DATA_PREFIX + "/books/"):
            return str(path_for(path))
        return super().translate_path(path)

    def list_directory(self, path):
        self.send_error(404)
        return None

    def do_HEAD(self):
        self.send_error(405)

    def json(self, value, status=200, *, etag=None):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if etag:
            self.send_header("ETag", etag)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def reading_state(self):
        try:
            source = (DATA / "state.json").open(encoding="utf-8")
        except FileNotFoundError:
            return self.json(empty_reading_state())
        with source:
            # Read the tag and the content from the same atomic file snapshot.
            info = os.fstat(source.fileno())
            etag = f'"{info.st_dev:x}-{info.st_ino:x}-{info.st_mtime_ns:x}-{info.st_size:x}"'
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.end_headers()
                return
            state = json.load(source)
        return self.json(state, etag=etag)

    def request_body(self, limit=2 * 1024 * 1024):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > limit:
            raise ValueError("文件或请求过大。")
        return self.rfile.read(length)

    def receive_file(self, target, limit):
        remaining = int(self.headers.get("Content-Length", "0"))
        if not 0 < remaining <= limit:
            raise ValueError("文件为空或超过当前大小上限。")
        checksum = hashlib.sha256()
        with target.open("wb") as output:
            while remaining:
                block = self.rfile.read(min(1024 * 1024, remaining))
                if not block:
                    raise ValueError("文件传输已中断，请重新选择文件。")
                output.write(block)
                checksum.update(block)
                remaining -= len(block)
            output.flush()
            os.fsync(output.fileno())
        return checksum.hexdigest()

    def same_origin(self):
        port = self.server.server_port
        if self.headers.get("Host") not in {f"127.0.0.1:{port}", f"localhost:{port}"}:
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in {
            f"http://127.0.0.1:{port}",
            f"http://localhost:{port}",
        }

    def authenticated(self):
        if not SESSION:
            return True
        try:
            cookies = SimpleCookie(self.headers.get("Cookie", ""))
            cookie = cookies.get("pb_session")
            value = self.headers.get("X-Page-Between-Session", "") or (
                cookie.value if cookie else ""
            )
            return session_matches(value)
        except (CookieError, TypeError):
            return False

    def do_GET(self):
        route = urlsplit(self.path)
        query = parse_qs(route.query)
        try:
            if not self.same_origin():
                return self.json({"error": "请求来源不受支持。"}, 403)
            if route.path == "/api/health":
                return self.json({"ready": True, "desktop": APP_MODE})
            if not self.authenticated():
                return self.json({"error": "请通过页间 App 打开此阅读空间。"}, 401)
            if route.path == "/api/book-source/settings":
                collection = library()
                return self.json({**book_source.settings(), "comments": fanqie_offline.settings(), "downloadFolders": collection.get("downloadFolders", {}),
                                  "folders": [{"name": f["name"], "id": f["id"]} for f in collection.get("folders", [])]})
            if route.path == "/api/book-source/comments":
                return self.json({"tasks": [fanqie_offline.progress(b) for b in library()["books"]
                                            if not b.get("deletedAt") and fanqie_offline.chapter_ids(b)]})
            if route.path == "/api/book-source/component":
                return self.json(dict(book_source.INSTALL))
            if route.path == "/api/book-source/cover":
                try:
                    mime, data = fanqie_source.cover_image(query.get("url", [""])[0])
                except ValueError:
                    return self.json({"error": "封面暂不可用。"}, 404)
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                try:
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            if route.path == "/api/book-source/task":
                ident = query.get("id", [""])[0]
                with SOURCE_LOCK:
                    if ident:
                        if ident not in SOURCE_TASKS:
                            raise ValueError("下载任务已过期。")
                        result = dict(SOURCE_TASKS[ident])
                    else:
                        latest = {task["ref"]: task for task in SOURCE_TASKS.values()}
                        tasks = []
                        for task in SOURCE_TASKS.values():
                            if task is not latest[task["ref"]] or task.get("dismissed"):
                                continue
                            summary = dict(task)
                            if "book" in summary:
                                book = summary["book"]
                                summary["book"] = readable_book(book) if "chapters" in book else book
                            tasks.append(summary)
                        result = {"tasks": tasks, "task": tasks[-1] if tasks else None}
                return self.json(result)
            if route.path in {"/api/margins", "/api/margins/item"}:
                book = book_for(query.get("book", [""])[0])
                if not book:
                    raise ValueError("找不到这本书。")
                items = book_margins.listing(book)
                if route.path.endswith("/item"):
                    item = next((item for item in items if item["id"] == query.get("id", [""])[0]), None)
                    if not item:
                        raise ValueError("找不到这条页边记录。")
                    return self.json({"item": item, "html": book_margins.preview(book, item), "translationHtml": ai_tutor.answer_html(item.get("translation", ""), source=True), "answerHtml": ai_tutor.answer_html(item.get("answer", ""))})
                if query.get("all") == ["1"]:
                    state = load(DATA / "state.json", {})
                    groups = {
                        "excerpts": items,
                        "bookmarks": [mark for mark in state.get("bookmarks", []) if mark.get("book") == book["id"]],
                        "translations": translation.history(book),
                        "conversations": ai_tutor.history(book["id"]),
                    }
                    return self.json({"items": book_margins.timeline(book, groups)})
                return self.json({"items": items})
            if route.path == "/api/book-source/translation":
                return self.json(translation.task(None, query.get("id", [""])[0]))
            if route.path == "/api/translation/status":
                return self.json(translation.status())
            if route.path == "/api/ai/status":
                return self.json(ai_tutor.status())
            if route.path in {"/api/translation/history", "/api/translation/task", "/api/translation/item"}:
                book = book_for(query.get("book", [""])[0])
                if not book:
                    raise ValueError("找不到这本书。")
                if route.path.endswith("/item"):
                    item = translation.lookup(book, query.get("id", [""])[0])
                    return self.json({**item, "sourceHtml": book_margins.preview(book, item)} if query.get("source") == ["1"] else item)
                return self.json(
                    {"items": translation.history(book)}
                    if route.path.endswith("/history")
                    else translation.task(book, query.get("id", [""])[0])
                )
            if route.path == "/api/settings":
                return self.json(service_settings.public_settings())
            if route.path == "/api/ai/conversations":
                book = book_for(query.get("book", [""])[0])
                if not book:
                    raise ValueError("找不到这本书。")
                ident = query.get("id", [""])[0]
                return self.json(
                    (book_margins.conversation_detail(book, ident) if query.get("source") == ["1"] else {"conversation": ai_tutor.conversation(ident, book["id"])})
                    if ident
                    else {"conversations": ai_tutor.history(book["id"])}
                )
            if route.path == "/api/library":
                data = library()
                data["books"] = [book for book in data["books"] if not book.get("deletedAt")]
                data["jobs"] = [job for job in data.get("jobs", []) if any(book["id"] == job.get("book") for book in data["books"])]
                for book in data["books"]:
                    if book.get("type") == "pdf":
                        try:
                            book["localPreparation"] = PDF_PREPARATION.status(book)
                        except (OSError, ValueError, KeyError):
                            book["localPreparation"] = {
                                "status": "error",
                                "completed": 0,
                                "total": book.get("pages", 0),
                                "failedPages": [],
                                "activePage": None,
                                "error": "暂时无法读取本机文字准备进度，请检查书籍文件。",
                            }
                return self.json(data)
            if route.path == "/api/books/removed":
                return self.json({"books":[{key:book.get(key) for key in ["id", "title", "author", "format", "deletedAt"]} for book in library()["books"] if book.get("deletedAt")]})
            if route.path == "/api/data/transfer/preview":
                return self.json(library_transfer.preview(library()["books"], path_for))
            if route.path == "/api/data/info":
                with RECOVERY_LOCK:
                    return self.json({**library_data.information(), "backup": local_backup.configuration()})
            if route.path == "/api/library-version":
                return self.json(
                    {
                        "revision": max(
                            (DATA / "library.json").stat().st_mtime_ns
                            if (DATA / "library.json").exists()
                            else 0,
                            PDF_PREPARATION.revision,
                        )
                    }
                )
            if route.path == "/api/formats":
                return self.json(
                    {
                        "formats": [
                            {
                                "extension": extension,
                                "parseDefault": defaults(extension),
                            }
                            for extension in sorted(SUPPORTED)
                        ],
                        "demo": DEMO,
                        "nativePalm": (
                            RUNTIME
                            / "页间掌上阅读.app/Contents/MacOS/page-between-palm"
                        ).exists(),
                    }
                )
            if route.path == "/api/state":
                return self.reading_state()
            if route.path.startswith("/api/downloads/"):
                prune_exports(CACHE)
                name = route.path.removeprefix("/api/downloads/")
                if not EXPORT_NAME.fullmatch(name):
                    raise ValueError("导出文件地址无效。")
                path = CACHE / "exports" / name
                if not path.is_file():
                    raise ValueError("导出文件已过期，请重新导出。")
                self.send_response(200)
                media_type = {
                    ".epub": "application/epub+zip",
                    ".pdf": "application/pdf",
                    ".json": "application/json",
                    ".txt": "text/plain; charset=utf-8",
                }.get(path.suffix, "application/zip")
                self.send_header("Content-Type", media_type)
                self.send_header("Content-Length", str(path.stat().st_size))
                self.send_header("Content-Disposition", "attachment" if path.suffix == ".txt" else f'attachment; filename="{name}"')
                self.end_headers()
                with path.open("rb") as stream:
                    shutil.copyfileobj(stream, self.wfile)
                return
            if route.path == "/api/ocr":
                book = book_for(query.get("book", [""])[0])
                page = int(query.get("page", ["0"])[0])
                if not book or book["type"] != "pdf":
                    raise ValueError("找不到这本 PDF。")
                if not book["parseEnabled"]:
                    return self.json({"disabled": True, "lines": []})
                if not 1 <= page <= book["pages"]:
                    raise ValueError("原书页码无效。")
                client = query.get("client", [""])[0]
                if client and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", client):
                    raise ValueError("阅读窗口标识无效。")
                data = PDF_PREPARATION.foreground(book, page, client)
                latest = book_for(book["id"]) or book
                return self.json(apply_enrichment({**data}, latest, page, "full"))
            if route.path == "/api/enrichment":
                book = book_for(query.get("book", [""])[0])
                page = int(query.get("page", ["0"])[0])
                if not book or book["type"] != "pdf" or not 1 <= page <= book["pages"]:
                    raise ValueError("原书页码无效。")
                return self.json({"blocks": page_enrichment(book, page)})
            if route.path == "/api/pdf/preparation":
                book = book_for(query.get("book", [""])[0])
                if not book or book["type"] != "pdf":
                    raise ValueError("请选择一本 PDF。")
                return self.json(document_status(book))
            if route.path == "/api/palm-status":
                return self.json(load(DATA / "palm-window.json", {}))
            requested = Path(unquote(route.path))
            if (
                any(part.startswith(".") for part in requested.parts)
                or "__pycache__" in requested.parts
            ):
                return self.send_error(404)
            if requested.parts[1:2] in [("data",), ("demo-data",)] and (
                len(requested.parts) < 3
                or "/" + requested.parts[1] != DATA_PREFIX
                or requested.parts[2] != "books"
            ):
                return self.send_error(404)
            if route.path.startswith(DATA_PREFIX + "/books/"):
                ident = unquote(route.path[len(DATA_PREFIX + "/books/") :]).split("/")[
                    0
                ]
                if not book_for(ident):
                    return self.send_error(404)
            else:
                target = (ROOT / str(requested).lstrip("/")).resolve()
                entrypoints = {
                    (ROOT / name).resolve()
                    for name in (
                        "index.html",
                        "app-v2.mjs",
                        "core.mjs",
                        "page-layout.mjs",
                        "layout.css",
                        "epub-reader.css",
                        "assets/favicon.svg",
                        "assets/paper-boat.png",
                    )
                }
                if route.path != "/" and not (
                    target in entrypoints
                    or (
                        target.is_relative_to((ROOT / "ui").resolve())
                        and target.suffix == ".mjs"
                    )
                    or any(
                        target.is_relative_to((ROOT / folder).resolve())
                        for folder in ("assets/fonts", "assets/vendor")
                    )
                ):
                    return self.send_error(404)
            return super().do_GET()
        except Exception as error:
            self.json({"error": str(error)}, 400)

    def do_POST(self):
        if not self.same_origin():
            return self.json({"error": "请求来源不受支持。"}, 403)
        if not self.authenticated():
            return self.json({"error": "阅读会话已过期，请重新打开 App。"}, 401)
        route = urlsplit(self.path)
        if route.path in {"/api/data/backup", "/api/data/transfer/export", "/api/export/epub", "/api/export/txt"}:
            with BOOK_ARCHIVES:
                return self.post_route(route)
        return self.post_route(route)

    def post_route(self, route):
        query = parse_qs(route.query)
        try:
            if route.path == "/api/data/transfer/import":
                with tempfile.TemporaryDirectory(prefix=".transfer-", dir=DATA.parent) as folder:
                    source = Path(folder) / "incoming.pbtransfer"
                    self.receive_file(source, library_transfer.MAX_TOTAL)
                    incoming = library_transfer.read(source, folder)
                    added, duplicates, failures = 0, 0, []
                    merged = {"excerpts": 0, "translations": 0, "conversations": 0, "bookmarks": 0}
                    for item in incoming:
                        with IMPORT_LOCKS[item["sha256"]], MUTEX:
                            collection = library()
                            state = load(DATA / "state.json", {})
                            positions = state.setdefault("positions", {})
                            marks = state.setdefault("bookmarks", [])
                            book = next((b for b in collection["books"] if b.get("sourceHash") == item["sha256"]), None)
                            existing = book is not None
                            if existing: duplicates += 1
                            try:
                                if not existing:
                                    named_folder = Path(folder) / uuid.uuid4().hex
                                    named_folder.mkdir()
                                    title = re.sub(r"[/\\\x00]", "_", item.get("title", ""))[:40] or "书籍"
                                    named = named_folder / (title + item["source"].suffix)
                                    shutil.copyfile(item["source"], named)
                                    book = import_book(named, enabled=True)
                                    book["title"] = item.get("title") or book["title"]
                                    book["author"] = item.get("author") or book.get("author", "")
                                    positions[book["id"]] = transfer_records.local_position(book, item["position"])
                                if item.get("recordsData") is not None:
                                    counts = transfer_records.import_book(book, item["recordsData"], item["imagesData"], state)
                                    for key, number in counts.items(): merged[key] += number
                                known = [mark for mark in marks if mark["book"] == book["id"]]
                                for mark in item.get("bookmarks", []):
                                    ident = mark.get("id") or uuid.uuid4().hex
                                    pos = transfer_records.local_position(book, mark["position"])
                                    if any(m["id"] == ident or (m["label"] == mark["title"] and library_transfer.position(m["position"]) == library_transfer.position(pos)) for m in known): continue
                                    value = {"id": ident, "book": book["id"], "label": mark["title"], "detail": "", "position": pos}
                                    if mark.get("createdAt") is not None: value["createdAt"] = mark["createdAt"]
                                    marks.append(value); known.append(value); merged["bookmarks"] += 1
                                if not existing:
                                    save(BOOK_ROOT / book["id"] / "book.json", book)
                                    collection["books"].append(book)
                                    save(DATA / "library.json", collection)
                                    added += 1
                                save(DATA / "state.json", state)
                            except (ValueError, OSError) as error:
                                failures.append({"title": item.get("title", ""), "error": str(error)})
                    return self.json({"added": added, "duplicates": duplicates, "merged": merged, "failures": failures})
            if route.path == "/api/data/restore":
                with (
                    RECOVERY_LOCK,
                    tempfile.TemporaryDirectory(
                        prefix=".backup-import-", dir=DATA.parent
                    ) as folder,
                ):
                    source = Path(folder) / "library.pbbackup"
                    self.receive_file(source, library_data.MAX_ARCHIVE)
                    return self.json(library_data.prepare_restore(source))
            if route.path == "/api/import":
                name = Path(query.get("name", [""])[0]).name
                if not name or len(name) > 240 or "\x00" in name:
                    raise ValueError("文件名无效。")
                extension = Path(name).suffix.lower()
                if extension not in SUPPORTED:
                    raise ValueError("暂不支持这个格式。")
                incoming = DATA / "incoming" / uuid.uuid4().hex
                incoming.mkdir(parents=True)
                source = incoming / name
                try:
                    digest = self.receive_file(source, 200 * 1024 * 1024)
                    with IMPORT_LOCKS[digest]:
                        duplicate = next(
                            (
                                old
                                for old in library()["books"]
                                if old["sourceHash"] == digest
                            ),
                            None,
                        )
                        if duplicate:
                            if duplicate.get("deletedAt"):
                                duplicate = set_book_deleted(duplicate["id"], False)
                            return self.json({"book": duplicate, "duplicate": True})
                        book = import_book(
                            source,
                            enabled=query.get(
                                "parse", ["1" if defaults(extension) else "0"]
                            )[0]
                            == "1",
                            shelf=query.get("shelf", [""])[0] or None,
                        )
                        with MUTEX:
                            collection = library()
                            if query.get("provider") == ["zlibrary"]:
                                library_folders.add_download(collection, book, "zlibrary")
                            else:
                                collection["books"].append(book)
                            save(DATA / "library.json", collection)
                        if book["parseEnabled"]:
                            start_job(book["id"])
                        return self.json({"book": book})
                finally:
                    shutil.rmtree(incoming, ignore_errors=True)
            payload = json.loads(
                self.request_body(
                    8 * 1024 * 1024
                    if route.path in {"/api/ai/start", "/api/ai/ask", "/api/margins"}
                    else 2 * 1024 * 1024
                )
            )
            if route.path == "/api/book-source/settings":
                with SOURCE_LOCK:
                    if any(task["status"] in SOURCE_BUSY for task in SOURCE_TASKS.values()):
                        raise ValueError("下载完成后再更改书源账号。")
                    return self.json(book_source.configure(payload))
            if route.path in {"/api/margins", "/api/margins/export"}:
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                if route.path.endswith("/export"):
                    with MUTEX:
                        state = load(DATA / "state.json", {})
                    return self.json(book_margins.export(book, state, payload.get("format")))
                return self.json({"item": book_margins.change(book, payload)})
            if route.path == "/api/folders":
                with MUTEX:
                    collection = library()
                    folders = library_folders.change(collection, payload)
                    save(DATA / "library.json", collection)
                return self.json({"folders": folders, "downloadFolders": collection.get("downloadFolders", {})})
            if re.fullmatch(r"/api/books/[A-Za-z0-9][A-Za-z0-9_-]{0,80}/(?:remove|restore)", route.path):
                return self.json({"book":set_book_deleted(route.path.split("/")[-2], route.path.endswith("/remove"))})
            if route.path == "/api/book-source/comments/settings":
                return self.json(fanqie_offline.configure(payload))
            if route.path in {"/api/book-source/comments", "/api/book-source/comments/download"}:
                book = book_for(payload.get("book"))
                if not book or not fanqie_offline.chapter_ids(book):
                    raise ValueError("找不到这本番茄小说。")
                if route.path.endswith("/download"):
                    if payload.get("action") == "pause":
                        fanqie_offline.pause(book["id"], pending=book.get("sourcePending"))
                    elif payload.get("action") == "fill":
                        if not fanqie_offline.settings()["download"]:
                            raise ValueError("请先设置每段下载条数。")
                        fanqie_offline.enqueue(book, fill=True)
                    else:
                        raise ValueError("评论下载操作无效。")
                    return self.json(fanqie_offline.progress(book))
                return self.json(fanqie_offline.read(book, payload))
            if route.path == "/api/book-source/install":
                return self.json(book_source.install_component())
            if route.path in {"/api/book-source/translation", "/api/book-source/translation/cancel"}:
                if not isinstance(payload, dict):
                    raise ValueError("翻译内容无效。")
                if route.path.endswith("/cancel"):
                    return self.json(translation.cancel(None, payload.get("id")))
                return self.json(translation.start(None, payload))
            if route.path == "/api/book-source/feed":
                return self.json(fanqie_preferences.call(payload))
            if route.path == "/api/book-source/query":
                return self.json(book_source.call(payload))
            if route.path == "/api/book-source/dismiss":
                with SOURCE_LOCK:
                    task = SOURCE_TASKS.get(book_source.bounded(payload.get("id"), 64))
                    if task and task["status"] not in SOURCE_BUSY:
                        task["dismissed"] = True
                        if task["ref"].startswith(fanqie_source.PREFIX) and not any(
                            other["ref"] == task["ref"] and other["status"] in SOURCE_BUSY
                            for other in SOURCE_TASKS.values()
                        ):
                            number = task["ref"].removeprefix(fanqie_source.PREFIX)
                            if fanqie_source.ID.fullmatch(number) and not (SOURCE_PARTIALS / number).is_symlink():
                                (SOURCE_PARTIALS / number / "task.json").unlink(missing_ok=True)
                return self.json({"ok": True})
            if route.path == "/api/book-source/download":
                return self.json(source_download(payload))
            if re.fullmatch(
                r"/api/books/[A-Za-z0-9][A-Za-z0-9_-]{0,80}/chapters", route.path
            ):
                ident = route.path.split("/")[-2]
                with MUTEX:
                    book = book_for(ident)
                    if not book:
                        raise ValueError("找不到这本书。")
                    if ident in RUNNING:
                        return self.json(
                            {"error": "这本书正在整理，请稍后再调整章节。"}, 409
                        )
                    if payload.get("revision", "") != book.get("structureRevision", ""):
                        return self.json(
                            {"error": "目录已在其他窗口更新，请重新打开后调整。"}, 409
                        )
                    updated = update_book(ident, chapter_edit.stage(book, payload))
                    chapter_edit.cleanup(updated)
                    return self.json({"book": updated})
            if route.path == "/api/data/backup/settings":
                return self.json(local_backup.configure(payload.get("frequency")))
            if route.path == "/api/data/backup/saved":
                ident = payload.get("id")
                if not isinstance(ident, str) or not re.fullmatch(r"[0-9a-f]{32}\.pbbackup", ident):
                    raise ValueError("备份标识无效。")
                local_backup.completed("manual", ident)
                return self.json({"saved": True})
            if route.path == "/api/data/transfer/export":
                with MUTEX:
                    state = load(DATA / "state.json", {})
                    collection = library()["books"]
                    plan = library_transfer.preview(collection, path_for)
                    if not plan["canExport"]:
                        raise ValueError("迁移包超过 1 GB 或没有可迁移书籍，请分批整理书库后重试。")
                    records, skipped = [], [item["title"] for item in plan["skipped"]]
                    eligible = set(plan["ids"])
                    for book in collection:
                        if book["id"] not in eligible:
                            continue
                        source = path_for(book["originalUrl"])
                        record = {"title": book["title"], "author": book.get("author", ""), "position": transfer_records.portable_position(book, state.get("positions", {}).get(book["id"], {})), "bookmarks": [{"id": m["id"], "title": m["label"], "position": transfer_records.portable_position(book, m["position"]), **({"createdAt": m["createdAt"]} if m.get("createdAt") is not None else {})} for m in state.get("bookmarks", []) if m["book"] == book["id"]], **transfer_records.export_book(book, state)}
                        records.append((record, source))
                ident = uuid.uuid4().hex + ".pbtransfer"
                directory = CACHE / "exports"
                directory.mkdir(parents=True, exist_ok=True)
                try:
                    count = library_transfer.write(directory / (ident[:32] + ".part"), records)
                    (directory / (ident[:32] + ".part")).replace(directory / ident)
                except Exception:
                    (directory / (ident[:32] + ".part")).unlink(missing_ok=True)
                    raise
                return self.json({"id": ident, "download": "/api/downloads/" + ident, "name": "页间迁移.pbtransfer", "books": count, "skipped": skipped})
            if route.path == "/api/data/backup":
                with book_margins.LOCK:
                    result = library_data.backup(backup_snapshot())
                prune_exports(CACHE)
                return self.json(
                    {**result, "download": "/api/downloads/" + result["id"]}
                )
            if route.path == "/api/data/approve-restore":
                with RECOVERY_LOCK:
                    return self.json(library_data.approve_restore())
            if route.path == "/api/data/cancel-restore":
                with RECOVERY_LOCK:
                    library_data.cancel_restore()
                return self.json({"cancelled": True})
            if route.path == "/api/data/previous":
                with RECOVERY_LOCK:
                    return self.json(library_data.prepare_previous())
            if route.path == "/api/data/clear-cache":
                return self.json(library_data.queue_cache_cleanup())
            if route.path == "/api/data/discard-export":
                discard_export(CACHE, payload.get("id"))
                return self.json({"discarded": True})
            if route.path in {"/api/export/epub", "/api/export/txt"}:
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                pages = (
                    mineru_api.page_range(payload.get("pages"), book["pages"])
                    if book["type"] == "pdf"
                    else None
                )
                exporter = text_export if route.path == "/api/export/txt" else epub_export
                result = exporter.build(book, pages)
                prune_exports(CACHE)
                return self.json(
                    {**result, "download": "/api/downloads/" + result["id"]}
                )
            if route.path == "/api/index/search":
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                if type(payload.get("previousOnly", False)) is not bool:
                    raise ValueError("检索范围无效。")
                return self.json(
                    book_index.search(
                        book,
                        payload.get("query", ""),
                        position=payload.get("position"),
                        previous_only=payload.get("previousOnly", False),
                    )
                )
            if route.path in {"/api/index/related", "/api/index/recap"}:
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                if route.path.endswith("/recap"):
                    return self.json(book_recap.recap(book, payload))
                query = payload.get("query", "")
                previous = payload.get("previousOnly", True)
                if not isinstance(query, str) or len(query) > 6000 or type(previous) is not bool:
                    raise ValueError("检索内容或范围无效。")
                scope = {"position": payload.get("position"), "previous_only": previous}
                book_index.search_scope(book, **scope)
                result = book_semantic.related(book, query.strip(), **scope)
                if result["available"]:
                    keyword = book_index.search(book, query, **scope)
                    result["results"] = book_semantic.fuse(query.strip(), keyword["results"], result["results"])
                return self.json(result)
            if route.path == "/api/pdf/align":
                book = book_for(payload.get("book"))
                page = payload.get("page")
                if (
                    not book
                    or book["type"] != "pdf"
                    or type(page) is not int
                    or not 1 <= page <= book["pages"]
                ):
                    raise ValueError("原书页码无效。")
                return self.json(
                    {
                        "groups": align_spans(
                            payload.get("spans"), page_enrichment(book, page)
                        )
                    }
                )
            if route.path == "/api/pdf/prepare":
                action = payload.get("action", "nearby")
                client = payload.get("client", "")
                if action in {"nearby", "leave"} and (
                    not isinstance(client, str)
                    or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", client)
                ):
                    raise ValueError("阅读窗口标识无效。")
                if action == "leave":
                    PDF_PREPARATION.leave(client)
                    return self.json({"left": True})
                book = book_for(payload.get("book"))
                if not book or book["type"] != "pdf":
                    raise ValueError("请选择一本 PDF。")
                if action == "nearby":
                    page = payload.get("page")
                    if type(page) is not int or not 1 <= page <= book["pages"]:
                        raise ValueError("原书页码无效。")
                    if book["parseEnabled"]:
                        PDF_PREPARATION.nearby(book, page, client)
                    return self.json({"queued": book["parseEnabled"]})
                if action == "all":
                    book = update_book(book["id"], {"parseEnabled": True})
                    return self.json({"local": PDF_PREPARATION.start(book)})
                if action == "pause":
                    return self.json({"local": PDF_PREPARATION.pause(book)})
                raise ValueError("文字准备操作无效。")
            if route.path == "/api/jobs/mineru":
                book = book_for(payload.get("book"))
                if not book or book["type"] != "pdf":
                    raise ValueError("请选择一本 PDF。")
                pages = mineru_api.page_range(payload.get("pages"), book["pages"])
                if type(payload.get("fresh", False)) is not bool:
                    raise ValueError("解析选项无效。")
                if type(payload.get("resume", False)) is not bool:
                    raise ValueError("继续任务选项无效。")
                service_settings.validated(
                    "mineru", service_settings.effective("mineru"), require_key=True
                )
                with MUTEX:
                    if book["id"] in RUNNING:
                        return self.json(
                            {"error": "这本书已有任务进行中，请稍后再试。"}, 409
                        )
                    previous = next(
                        (
                            entry
                            for entry in library()["jobs"]
                            if entry.get("book") == book["id"]
                            and entry.get("kind") == "mineru"
                        ),
                        None,
                    )
                    fresh = payload.get("fresh", False)
                    if payload.get("resume") and (
                        not previous
                        or previous.get("status") not in {"paused", "error"}
                        or previous.get("pages") != pages
                        or fresh
                    ):
                        raise ValueError("原任务或页段已变化，请重新选择解析范围。")
                    if (
                        not fresh
                        and previous
                        and previous.get("status") in {"paused", "error"}
                        and previous.get("pages") == pages
                    ):
                        fresh = previous.get("resetId") or False
                    update_book(book["id"], {"parseEnabled": True})
                    start_job(
                        book["id"],
                        kind="mineru",
                        pages=pages,
                        fresh=fresh,
                        retry=True,
                    )
                return self.json({"book": book_for(book["id"]), "started": True})
            if route.path == "/api/jobs/pause":
                ident = payload.get("book")
                with MUTEX:
                    pausing = ident in CANCELS
                    if ident in CANCELS:
                        CANCELS[ident].set()
                return self.json({"paused": pausing})
            if route.path == "/api/settings/models":
                if not isinstance(payload, dict):
                    raise ValueError("模型服务无效。")
                return self.json(service_settings.available_models(payload.get("service"), payload.get("config")))
            if route.path in {"/api/settings/save", "/api/settings/test"}:
                if not isinstance(payload, dict):
                    raise ValueError("服务配置无效。")
                service = payload.get("service")
                config = payload.get("config")
                if route.path.endswith("/save"):
                    return self.json(service_settings.update(service, config))
                snapshot = service_settings.candidate(service, config, require_key=True)
                if service == "translation":
                    if snapshot["provider"] == "google":
                        translation.google_translation.request("A quiet page.", "en", "zh-CN", {"event": threading.Event()})
                        return self.json({"message": "Google 翻译连接成功。测试未保存设置。"})
                    if snapshot["useChatModel"]:
                        snapshot = service_settings.ai_configuration()
                if service in {"ai", "translation"}:
                    endpoint = snapshot.get("url") or snapshot["baseUrl"]
                    if not endpoint.endswith("/chat/completions"):
                        endpoint += "/chat/completions"
                    ai_tutor.complete(
                        {**snapshot, "url": endpoint},
                        [{"role": "user", "content": "这是连接测试，请只回复 OK。"}],
                        max_tokens=512,
                        timeout=45,
                    )
                    return self.json(
                        {"message": "连接成功，所选模型已返回回答。测试未保存设置。"}
                    )
                return self.json(
                    {
                        "message": "配置格式检查通过。Token 有效性将在实际解析任务中确认。",
                        "verified": False,
                    }
                )
            if route.path in {"/api/translation/start", "/api/translation/cancel", "/api/translation/favorite"}:
                if not isinstance(payload, dict):
                    raise ValueError("翻译内容无效。")
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                if route.path.endswith("/start"):
                    return self.json(translation.start(book, payload))
                if route.path.endswith("/cancel"):
                    return self.json(translation.cancel(book, payload.get("id")))
                return self.json(translation.favorite(book, payload.get("id"), payload.get("favorite")))
            if route.path == "/api/translation/preview":
                if not isinstance(payload, dict) or not isinstance(payload.get("source"), dict):
                    raise ValueError("原文选段无效。")
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                return self.json({"html": translation.preview(book, payload["source"], payload.get("text"))})
            if route.path == "/api/ai/preview":
                if not isinstance(payload, dict):
                    raise ValueError("选段内容无效。")
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                return self.json({"html": ai_tutor.source_preview(book, payload, quote_limit=24000)})
            if route.path == "/api/ai/cancel":
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                return self.json(
                    {
                        "conversation": ai_tutor.cancel(
                            payload.get("conversation"), book["id"]
                        )
                    }
                )
            if route.path in {"/api/ai/ask", "/api/ai/start"}:
                book = book_for(payload.get("book"))
                if not book:
                    raise ValueError("找不到这本书。")
                try:
                    action = (
                        ai_tutor.start
                        if route.path.endswith("/start")
                        else ai_tutor.ask
                    )
                    return self.json({"conversation": action(book, payload)})
                except ai_tutor.TutorError as error:
                    return self.json(
                        {"error": str(error), "conversation": error.conversation},
                        502 if error.conversation else 400,
                    )
            if route.path == "/api/state":
                with MUTEX:
                    state = load(DATA / "state.json", empty_reading_state())
                    if isinstance(payload.get("prefs"), dict):
                        state.setdefault("prefs", {}).update(payload["prefs"])
                    for ident, preferences in payload.get("bookPrefs", {}).items():
                        if book_for(ident):
                            if preferences is None:
                                state.get("bookPrefs", {}).pop(ident, None)
                            elif isinstance(preferences, dict):
                                state.setdefault("bookPrefs", {}).setdefault(ident, {}).update(preferences)
                    for ident, position in payload.get("positions", {}).items():
                        if isinstance(position, dict) and position.get(
                            "updatedAt", 0
                        ) >= state.setdefault("positions", {}).get(ident, {}).get(
                            "updatedAt", 0
                        ):
                            state["positions"][ident] = position
                    for field in ["bookmarks", "lastBook", "schema", "fanqieFeed"]:
                        if field in payload:
                            state[field] = payload[field]
                    changes = payload.get("bookmarkChanges", {})
                    if changes:
                        book_types = {
                            book["id"]: book.get("type") for book in library()["books"]
                        }
                        removed = [
                            mark for mark in state.get("bookmarks", [])
                            if mark["id"] in changes.get("remove", [])
                        ]
                        state["bookmarks"] = [
                            mark
                            for mark in state.get("bookmarks", [])
                            if mark["id"] not in changes.get("remove", [])
                            and not any(
                                same_bookmark_place(mark, old, book_types)
                                for old in removed
                            )
                        ]
                        for mark in changes.get("add", []):
                            if mark.get("id") and not any(
                                old["id"] == mark["id"]
                                or same_bookmark_place(old, mark, book_types)
                                for old in state["bookmarks"]
                            ):
                                state["bookmarks"].append(mark)
                    state["revision"] = state.get("revision", 0) + 1
                    state["writer"] = str(payload.get("writer", ""))[:80]
                    save(DATA / "state.json", state)
                return self.json(state)
            if route.path.startswith("/api/books/"):
                ident = route.path.rsplit("/", 1)[-1]
                book = book_for(ident)
                if not book:
                    raise ValueError("找不到这本书。")
                patch = {
                    key: payload[key]
                    for key in ["parseEnabled", "onShelf", "shelf", "title"]
                    if key in payload
                }
                if "parseEnabled" in patch and not isinstance(
                    patch["parseEnabled"], bool
                ):
                    raise ValueError("解析开关无效。")
                if "reparse" in payload and type(payload["reparse"]) is not bool:
                    raise ValueError("重试选项无效。")
                if "pageOffset" in payload:
                    patch.update(page_offset_patch(book, payload["pageOffset"]))
                result = update_book(ident, patch)
                if (
                    payload.get("reparse")
                    or patch.get("parseEnabled", book["parseEnabled"])
                    != book["parseEnabled"]
                ):
                    if book["type"] == "txt" or result["parseEnabled"]:
                        start_job(ident)
                return self.json({"book": result})
            if route.path == "/api/palm":
                book = book_for(payload.get("book"))
                if (
                    not book
                    or book["type"] == "pdf"
                    or book.get("layout") in {"comic", "pre-paginated"}
                ):
                    raise ValueError("掌上模式用于可重排的文字书。")
                binary = RUNTIME / "页间掌上阅读.app/Contents/MacOS/page-between-palm"
                if not binary.exists():
                    raise ValueError("掌上窗口尚未准备好，请重启本地服务。")
                port = self.server.server_port
                url = f"http://127.0.0.1:{port}/?mode=palm&native=1&book=" + book["id"]
                with MUTEX:
                    status = load(DATA / "palm-window.json", {})
                    if status.get("visible") and status.get("pid"):
                        try:
                            os.kill(int(status["pid"]), 0)
                            save(
                                DATA / "palm-command.json",
                                {"url": url, "nonce": uuid.uuid4().hex},
                            )
                            return self.json({"opened": True, "reused": True})
                        except (OSError, ValueError):
                            pass
                    (DATA / "palm-command.json").unlink(missing_ok=True)
                    with (DATA / "palm.log").open("a") as log:
                        process = subprocess.Popen(
                            [str(binary), url, str(DATA / "palm-window.json")],
                            stdout=log,
                            stderr=log,
                            start_new_session=True,
                        )
                    save(
                        DATA / "palm-window.json",
                        {
                            "visible": True,
                            "loaded": False,
                            "pid": process.pid,
                            "url": url,
                        },
                    )
                    return self.json({"opened": True})
            return self.json({"error": "没有这个接口。"}, 404)
        except Exception as error:
            self.json({"error": str(error)}, 400)


def resume_pending_jobs():
    for book in library()["books"]:
        if book.get("processing") != "pending":
            continue
        if not book["parseEnabled"] and book["type"] != "txt":
            update_book(
                book["id"],
                {
                    "processing": "ready",
                    "processingNote": "已关闭增强解析，保留原书阅读。",
                },
            )
            continue
        previous = next(
            (job for job in library()["jobs"] if job.get("book") == book["id"]), {}
        )
        if (
            book["type"] == "pdf"
            and previous.get("kind") == "mineru"
            and previous.get("pages")
        ):
            start_job(
                book["id"],
                kind="mineru",
                pages=previous["pages"],
                fresh=previous.get("resetId") or False,
            )
        else:
            start_job(book["id"])


def backup_snapshot():
    with MUTEX, ai_tutor.LOCK:
        return {"library.json": library(), "state.json": fanqie_preferences.backup_state(load(DATA / "state.json", {})), "ai-conversations.json": ai_tutor.records()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8779 if DEMO else 8778)
    parser.add_argument("--demo", action="store_true")
    arguments = parser.parse_args()
    if APP_MODE:
        import fcntl
        import signal

        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        if os.getpgrp() != os.getpid():
            os.setsid()
        DATA.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        instance_lock = (DATA.parent / (DATA.name + ".instance.lock")).open("a")
        try:
            fcntl.flock(instance_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit(
                "此书库已由另一个页间进程使用，请先关闭已有窗口。"
            ) from None
    library_data.apply_pending_restore()
    library_data.apply_cache_cleanup()
    library_data.prune_disposable_cache()
    build_native()
    if not (DATA / "library.json").exists():
        if DEMO:
            from scripts.create_demo import prepare

            prepare()
        else:
            save(DATA / "library.json", {"books": [], "jobs": []})
    if DEMO:
        from scripts.create_demo import upgrade

        try:
            upgrade()
        except (OSError, ValueError):
            print("演示增强资料暂未更新，已有书库保留。", file=sys.stderr)
    collection = library()
    if library_folders.initialize(collection):
        save(DATA / "library.json", collection)
    upgrade_pdf_outlines()
    for book in library()["books"]:
        chapters = book.get("chapters") or []
        if not book.get("sourceRef") and chapters and re.search(r"/EPUB/c[0-9]{15,24}\.xhtml$", chapters[0].get("url", "")):
            try:
                source, _ = fanqie_source.previous_snapshot(path_for(book["originalUrl"]))
                if source:
                    update_book(book["id"], source)
            except (KeyError, ValueError, OSError):
                pass
    server = ReaderServer(
        ("127.0.0.1", arguments.port), partial(Handler, directory=str(ROOT))
    )
    parent = os.environ.pop("PAGE_BETWEEN_PARENT_PID", "")
    if APP_MODE and parent.isdigit():

        def follow_parent():
            while os.getppid() == int(parent):
                time.sleep(1)
            import signal

            os.killpg(os.getpgrp(), signal.SIGTERM)

        threading.Thread(target=follow_parent, daemon=True).start()
    restore_source_downloads()
    fanqie_offline.restore(library()["books"])
    resume_pending_jobs()
    PDF_PREPARATION.restore(library()["books"])
    if APP_MODE:
        print(json.dumps({"ready": True, "port": server.server_port}), flush=True)
    else:
        print(f"页间：http://127.0.0.1:{server.server_port}/", flush=True)
    def scheduled_backups():
        while True:
            try:
                if not RUNNING and not any(task["status"] in SOURCE_BUSY for task in list(SOURCE_TASKS.values())):
                    with BOOK_ARCHIVES:
                        local_backup.automatic(backup_snapshot)
            except (OSError, ValueError):
                pass
            time.sleep(60)
    threading.Thread(target=scheduled_backups, daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
