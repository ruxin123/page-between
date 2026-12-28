"""Local, time-limited candidate set shared by both Fanqie feeds."""

import json
from collections import Counter
from functools import lru_cache
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from itertools import zip_longest

import fanqie_source as source
from paths import CACHE

DAY = 86400
REFRESH = DAY // 4
COOLDOWN = 90 * DAY
POOL_LIMIT = 1200
BATCH_SIZE = 20
RATING_WINDOW = 30
PREMIUM_WINDOW = 40
RECENT_SLOTS = 4
DATABASE = CACHE / "fanqie-catalog.sqlite"
LOCK = threading.Lock()
WORKERS = ThreadPoolExecutor(max_workers=5, initializer=source.init_download_session,
                             thread_name_prefix="fanqie-catalog")


def categories(gender):
    try:
        data = source.api_data(source.SITE + "/api/author/book/category_list/v0/", {"gender": gender}, data_type=list)
        return [(item["name"].strip(), item["category_id"]) for item in data
                if isinstance(item, dict) and item.get("label") == "主分类"
                and type(item.get("category_id")) is int and isinstance(item.get("name"), str) and item["name"].strip()]
    except (ValueError, TypeError, KeyError, AttributeError):
        return []  # Unfiltered library pages work without the classification index.


def update_time(book):
    value = str(book.get("last_chapter_time", ""))
    return int(value) if value.isdecimal() and len(value) <= 12 else 0


def library_page(query):
    try:
        data = source.api_data(source.SITE + "/api/author/library/book_list/v0/", {
            "page_count": 18, "book_type": -1, "sort": 1, **query,
        })
        # sort=1 selects a recent page, but records on it can arrive out of order.
        books = [book for book in data["book_list"] if isinstance(book, dict)
                 and source.ID.fullmatch(str(book.get("book_id", "")))]
        return [str(book["book_id"]) for book in sorted(books, key=update_time, reverse=True)]
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


def metadata(ident):
    # The library sends font-dependent titles and no scores. Use the same public
    # metadata as book details; never interpret the reader count as a rating.
    ref = source.PREFIX + ident
    book = source.share_metadata(ref)
    title = source.title_text(book.get("title")).strip()
    author = book.get("author")
    author = source.title_text(author.get("name") if isinstance(author, dict) else author)
    if not title or source.INVALID_TEXT.search(title + author):
        return None
    tags = book.get("category_tags")
    return {
        "ref": ref, "title": title, "author": author, "format": "epub",
        "category": source.title_text(tags[0]) if isinstance(tags, list) and tags else "",
        "cover": source.cover_link(book.get("cover_url")),
        "words": source.word_count(book.get("word_count")),
        "rating": source.rating_text(book.get("score")),
        "serial": source.serial_status(book.get("creation_status")),
    }


_last_categories = {}


@lru_cache(maxsize=2)
def category_index(gender, cycle):
    current = categories(gender)
    if current:
        _last_categories[gender] = current
    return _last_categories.get(gender, [])


def queries(topics, cycle, turn, premium):
    # Mix a current page, a rotating length/status slice and a subject. Both
    # channels are sampled every turn, even for an established preference.
    gender = (cycle + turn) % 2
    lengths = (4, 3, 4, 2) if premium else (2, 3, 1, -1, 4, 0)
    length = lengths[(cycle + turn) % len(lengths)]
    subject_gender = (cycle // 2 + turn) % 2
    choices = category_index(subject_gender, cycle)
    matches = [key for name in topics for label, key in choices if label == name]
    subjects = matches if matches and turn % 3 != 2 else [key for _, key in choices]
    category = subjects[(cycle + turn) % len(subjects)] if subjects else -1
    return [
        dict(gender=gender, category_id=-1, word_count=4 if premium else -1,
             creation_status=-1, page_index=turn % 100),
        dict(gender=1 - gender, category_id=-1, word_count=length,
             creation_status=0 if turn % 3 == 1 else -1, page_index=(cycle + turn * 7) % 45),
        dict(gender=subject_gender, category_id=category, word_count=-1,
             creation_status=-1, page_index=(cycle + turn) % 8),
    ]


def select_books(records, premium):
    """Choose from time-ordered, interleaved sources. Ties retain discovery order."""
    def score(pair):
        return float(source.rating_text(pair[1].get("rating")) or 0)

    ranked = sorted(records, key=score, reverse=True)
    if premium:
        return ranked[:BATCH_SIZE]
    best = ranked[:BATCH_SIZE - RECENT_SLOTS]
    chosen = {ident for ident, _ in best}
    recent = [pair for pair in records if pair[0] not in chosen]
    return best + recent[:RECENT_SLOTS]


def harvest(db, topics, now, turn, premium, excluded):
    pages = list(WORKERS.map(library_page, queries(topics, now // REFRESH, turn, premium)))
    if all(page is None for page in pages):
        raise ValueError("番茄书库暂时无法连接，请稍后重试。")
    # Interleave before deduplication so a single busy category cannot fill the pool.
    ids = dict.fromkeys(str(i) for group in zip_longest(*(p or [] for p in pages))
                        for i in group if i)
    new, returning = [], []
    for ident in ids:
        if ident in excluded:
            continue
        # A screening miss skips only the current six-hour cycle, not 90 days.
        if db.execute("SELECT 1 FROM screened WHERE id=?", (ident,)).fetchone():
            continue
        prior = db.execute("SELECT expires FROM books WHERE id=?", (ident,)).fetchone()
        if not prior:
            new.append(ident)
        elif prior[0] + COOLDOWN <= now:
            returning.append(ident)
    window = PREMIUM_WINDOW if premium else RATING_WINDOW
    revisit = returning[:1] if len(new) >= BATCH_SIZE - 1 else []
    shortlist = set(new[:window - len(revisit)] + revisit)
    checked = [ident for ident in ids if ident in shortlist]
    records = [(ident, row) for ident, row in zip(checked, WORKERS.map(metadata, checked)) if row]
    if checked and not records:
        raise ValueError("暂时无法读取番茄作品信息，请稍后重试。")
    if revisit and len(records) < BATCH_SIZE:
        records = [pair for pair in records if pair[0] not in revisit]
    selected = select_books(records, premium)
    admitted = {ident for ident, _ in selected}
    db.executemany("INSERT OR IGNORE INTO screened VALUES(?)",
                   ((ident,) for ident, _ in records if ident not in admitted))
    for ident, row in selected:
        # Stagger the exits without resetting the clock on subsequent chapter updates.
        expires = now + (3 + int(ident) % 5) * DAY
        row.update(enteredAt=now * 1000, expiresAt=expires * 1000)
        db.execute("INSERT OR REPLACE INTO books VALUES(?,?,?)",
                   (ident, expires, json.dumps(row, ensure_ascii=False)))
    return len(selected)


def writer_book(name):
    """Resolve a pen name through a known work, without refreshing the feed."""
    if DATABASE.is_file():
        try:
            with closing(sqlite3.connect(DATABASE.as_uri() + "?mode=ro", uri=True)) as db:
                result = db.execute("SELECT id FROM books WHERE body IS NOT NULL "
                                    "AND json_extract(body, '$.author')=? ORDER BY rowid DESC LIMIT 1",
                                    (name,)).fetchone()
                if result:
                    return source.PREFIX + result[0]
        except sqlite3.Error:
            pass


def catalog(topics=None, *, more=False, premium=False, cache_only=False, excluded=None):
    excluded = {s.removeprefix(source.PREFIX) for s in excluded if isinstance(s, str)} if isinstance(excluded, list) else set()
    topics = [s for s in topics[:5] if isinstance(s, str)] if isinstance(topics, list) else []
    DATABASE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Other windows can read the last committed pool during a slow harvest.
    if cache_only and DATABASE.exists():
        with closing(sqlite3.connect(DATABASE)) as db:
            if db.execute("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('books','refresh')").fetchone()[0] == 2:
                now = int(time.time())
                cycle = now // REFRESH
                last = db.execute("SELECT cycle,turn FROM refresh").fetchone()
                rows = [json.loads(body) for body, in db.execute(
                    "SELECT body FROM books WHERE body IS NOT NULL AND expires>? ORDER BY rowid", (now,))]
                refreshed = bool(last and last[0] == cycle and last[1])
                return {"rows": rows, "refreshAt": (cycle + int(refreshed)) * REFRESH * 1000}
    with LOCK, closing(sqlite3.connect(DATABASE)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS books(id TEXT PRIMARY KEY, expires INTEGER, body TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS refresh(cycle INTEGER, turn INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS screened(id TEXT PRIMARY KEY)")
        now = int(time.time())
        cycle = now // REFRESH
        # Keep only an ID and expiry for retired books, including those never displayed.
        db.execute("UPDATE books SET body=NULL WHERE expires<=? AND body IS NOT NULL", (now,))
        db.commit()
        previous, turn = db.execute("SELECT cycle,turn FROM refresh").fetchone() or (-1, 0)
        if previous != cycle:
            turn = 0
            db.execute("DELETE FROM screened")
            db.commit()
        if not cache_only and (more or not turn):
            try:
                for _ in range(2):
                    added = harvest(db, topics, now, turn, premium, excluded)
                    turn += 1
                    if added:
                        break
                db.execute("DELETE FROM refresh")
                db.execute("INSERT INTO refresh VALUES(?,?)", (cycle, turn))
                db.commit()
            except ValueError:
                if more or not db.execute("SELECT 1 FROM books WHERE body IS NOT NULL").fetchone():
                    raise
        records = [(ident, json.loads(body)) for ident, body in db.execute(
            "SELECT id,body FROM books WHERE body IS NOT NULL ORDER BY rowid")]
        if len(records) > POOL_LIMIT:
            sizes = Counter(row.get("category") for _, row in records)
            ordered = sorted(records, key=lambda item: (item[0] not in excluded,
                             -sizes[item[1].get("category")], item[1]["enteredAt"]))
            retired = {ident for ident, _ in ordered[:len(records)-POOL_LIMIT]}
            db.executemany("UPDATE books SET body=NULL, expires=? WHERE id=?", ((now, i) for i in retired))
            db.commit()
            records = [(i, row) for i, row in records if i not in retired]
        return {"rows": [row for _, row in records], "refreshAt": (cycle + int(bool(turn))) * REFRESH * 1000}
