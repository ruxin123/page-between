"""Download Fanqie discussions once. Reading a thread never starts a download."""

import base64
import json
import re
import sqlite3
import threading
import zlib
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import closing
from io import BytesIO

from PIL import Image

import fanqie_source as source
from paths import BOOK_ROOT
from service_settings import CONFIG
from storage import load, save

SETTINGS = CONFIG.with_name("fanqie-comments.json")
DEFAULTS = {"display": 20, "download": 20, "showCount": True}
MINIMUM = {"display": 1, "download": 0}
CHAPTER = re.compile(r"/EPUB/c([0-9]{15,24})\.xhtml$")
BOOKS = ThreadPoolExecutor(6, thread_name_prefix="comment-book", initializer=source.init_download_session)
REQUESTS = ThreadPoolExecutor(12, thread_name_prefix="comments", initializer=source.init_download_session)
LOCK = threading.RLock()
ARCHIVES = threading.Lock()
JOBS = {}
ERRORS = {}
PAUSED = set()


def settings():
    return DEFAULTS | load(SETTINGS, {})


def configure(payload):
    with LOCK:
        values = settings()
        for key, value in payload.items():
            if key == "showCount" and type(value) is bool:
                values[key] = value
            elif key in MINIMUM and type(value) is int and MINIMUM[key] <= value <= 2147483647:
                values[key] = value
            else:
                raise ValueError("请输入有效的评论条数。")
        save(SETTINGS, values)
        return values


def chapter_ids(book, start=0):
    if not re.fullmatch(r"fanqie:[0-9]{15,24}", book.get("sourceRef") or ""):
        return []
    return [m[1] for c in book["chapters"][start:] if (m := CHAPTER.search(c["url"]))]


def database(ident):
    return BOOK_ROOT / ident / "comments.sqlite"


def thumbnail(url):
    try:
        _, content = source.cover_image(url)
        with Image.open(BytesIO(content)) as image:
            image.thumbnail((360, 360))
            out = BytesIO()
            image.convert("RGB").save(out, "JPEG", quality=75)
            return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")
    except (ValueError, OSError, Image.DecompressionBombError):
        return None


def retry_once(stop, fetch, *args):
    try:
        return fetch(*args)
    except (OSError, ValueError):
        if stop.wait(0.6):
            raise
        return fetch(*args)


def snapshot(ref, chapter, paragraph, limit, stop):
    rows = {}
    offset = 0
    while True:
        if stop.is_set():
            return None
        page = retry_once(stop, source.comments, ref, chapter, paragraph, offset, limit - len(rows))
        if not offset:
            count, quote = page["count"], page["quote"]
        for row in page["rows"]:
            rows.setdefault(row["id"], row)
            if len(rows) == limit:
                break
        if len(rows) == limit or not page["next"] or not page["rows"]:
            break
        offset = page["next"]
    for row in rows.values():
        for message in [row, *row["replies"]]:
            if stop.is_set():
                return None
            message["images"] = [data for url in message["images"] if (data := thumbnail(url))]
    body = json.dumps(list(rows.values()), ensure_ascii=False, separators=(",", ":")).encode()
    return chapter, -1 if paragraph is None else paragraph, count, quote, zlib.compress(body, 1)


def download_chapter(db, ident, ref, chapter, limit, stop):
    saved = {i for i, in db.execute("SELECT paragraph FROM threads WHERE chapter=?", (chapter,))}
    path = BOOK_ROOT / ident / "content" / "EPUB" / f"c{chapter}.xhtml"
    size = len(source.reader_paragraphs(path.read_text()))
    indices = retry_once(stop, source.discussion_index, ref, chapter)
    missing = [i for i in sorted(indices) if i < size and i not in saved]
    if -1 not in saved:
        missing.insert(0, None)
    pending = set()
    failed = False
    while pending or missing:
        while missing and len(pending) < 8 and not stop.is_set():
            pending.add(REQUESTS.submit(snapshot, ref, chapter, missing.pop(0), limit, stop))
        if not pending:
            break
        finished, pending = wait(pending, return_when=FIRST_COMPLETED)
        batch = []
        for task in finished:
            try:
                result = task.result()
                if result:
                    batch.append(result)
            except (ValueError, OSError):
                failed = True
        if batch:
            with ARCHIVES, db:
                db.executemany("INSERT OR IGNORE INTO threads VALUES (?,?,?,?,?)", batch)
    return not failed and not stop.is_set()


def prepare(book, ids, limit, *, fill=False):
    """Persist an explicit download request. A resumed thread keeps its original quota."""
    if not ids or not limit:
        return
    with ARCHIVES, closing(sqlite3.connect(database(book["id"]))) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS chapters (id TEXT PRIMARY KEY, quota INTEGER, state TEXT)")
        db.execute("""CREATE TABLE IF NOT EXISTS threads (
            chapter TEXT, paragraph INTEGER, total INTEGER, quote TEXT, body BLOB,
            PRIMARY KEY (chapter, paragraph))""")
        db.executemany("INSERT OR IGNORE INTO chapters VALUES (?, ?, 'queued')", ((i, limit) for i in ids))
        if fill:
            db.execute("UPDATE chapters SET state='queued' WHERE state='partial'")


def start(book):
    ident = book["id"]
    if not database(ident).exists() or book.get("deletedAt"):
        return
    with LOCK, closing(sqlite3.connect(database(ident))) as db:
        requested = db.execute("SELECT id,quota FROM chapters WHERE state='queued' ORDER BY rowid").fetchall()
        if not requested:
            return
        valid = set(chapter_ids(book))
        queued = {chapter: limit for chapter, limit in requested if chapter in valid}
        if not queued:
            return
        # Claim once. Interrupted downloads need an explicit resume, including after restart.
        with ARCHIVES, db:
            db.execute("UPDATE chapters SET state='partial' WHERE state='queued'")
        ERRORS.pop(ident, None)
        if ident in JOBS:
            JOBS[ident]["queue"].update(queued)
            return
        stop = threading.Event()
        JOBS[ident] = {"queue": queued, "stop": stop}
        BOOKS.submit(run, ident, book["sourceRef"], queued, stop)


def restore(books):
    for book in books:
        if not book.get("deletedAt") and chapter_ids(book):
            try:
                start(book)
            except sqlite3.Error:
                ERRORS[book["id"]] = "本地评论暂时无法读取"


def enqueue(book, first=0, *, fill=False):
    try:
        with LOCK:
            if fill:
                PAUSED.discard(book["id"])
            elif book["id"] in PAUSED:
                if not book.get("sourcePending"):
                    PAUSED.discard(book["id"])
                return
            prepare(book, chapter_ids(book, first), settings()["download"], fill=fill)
            start(book)
    except (OSError, sqlite3.Error, ValueError):
        ERRORS[book["id"]] = "评论保存失败"


def pause(ident, *, pending=False):
    if job := JOBS.get(ident):
        if pending:
            PAUSED.add(ident)
        job["stop"].set()


def run(ident, ref, queue, stop):
    try:
        with closing(sqlite3.connect(database(ident))) as db:
            db.execute("PRAGMA synchronous=NORMAL")
            failures = 0
            while True:
                with LOCK:
                    if not queue or stop.is_set():
                        JOBS.pop(ident)
                        return
                    chapter = next(iter(queue))
                try:
                    done = download_chapter(db, ident, ref, chapter, queue[chapter], stop)
                except (ValueError, OSError, TypeError, AttributeError):
                    done = False
                if done:
                    with ARCHIVES, db:
                        db.execute("UPDATE chapters SET state='done' WHERE id=?", (chapter,))
                    failures = 0
                elif not stop.is_set():
                    failures += 1
                    ERRORS[ident] = "部分评论未下载"
                    if failures >= 3:
                        stop.set()
                with LOCK:
                    del queue[chapter]
    except Exception:
        stop.set()
        with LOCK:
            ERRORS[ident] = "评论下载中断"
            JOBS.pop(ident, None)


def progress(book):
    ident = book["id"]
    path = database(ident)
    done = 0
    if path.exists():
        try:
            with closing(sqlite3.connect(path)) as db:
                done = db.execute("SELECT count(*) FROM chapters WHERE state='done'").fetchone()[0]
        except sqlite3.Error:
            ERRORS[ident] = "本地评论暂时无法读取"
    with LOCK:
        job = JOBS.get(ident)
        return {"id": ident, "title": book["title"], "done": done, "total": len(book["chapters"]),
                "running": bool(job), "stopping": bool(job and job["stop"].is_set()),
                "error": ERRORS.get(ident)}


def read(book, payload):
    ident, chapter = book["id"], payload.get("chapter")
    if chapter not in chapter_ids(book):
        raise ValueError("找不到这章的评论。")
    prefs = settings()
    with LOCK:
        job = JOBS.get(ident)
        result = {"pending": bool(job and chapter in job["queue"]), "showCount": prefs["showCount"], "marks": {}}
    path = database(ident)
    if not path.exists():
        return result
    with closing(sqlite3.connect(path)) as db:
        if "paragraph" not in payload:
            result["marks"] = {str(i): {"count": total, "quote": quote} for i, total, quote in db.execute(
                "SELECT paragraph,total,quote FROM threads WHERE chapter=? AND paragraph>=0 AND total>0", (chapter,))}
            return result
        position = payload["paragraph"]
        if position is not None and (type(position) is not int or not 0 <= position <= 99999):
            raise ValueError("段落编号无效。")
        row = db.execute("SELECT total,quote,body FROM threads WHERE chapter=? AND paragraph=?",
                         (chapter, -1 if position is None else position)).fetchone()
        if row:
            total, quote, compressed = row
            rows = json.loads(zlib.decompress(compressed))
            result.update(count=total, quote=quote, saved=len(rows), rows=rows[:prefs["display"]])
        return result
