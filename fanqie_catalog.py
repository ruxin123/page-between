"""Local, time-limited candidate set shared by both Fanqie feeds."""

import json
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
DATABASE = CACHE / "fanqie-catalog.sqlite"
LOCK = threading.Lock()
WORKERS = ThreadPoolExecutor(max_workers=5, initializer=source.init_download_session,
                             thread_name_prefix="fanqie-catalog")


def categories(gender):
    try:
        data = source.api_data(source.SITE + "/api/author/book/category_list/v0/", {"gender": gender})
        return [(item["name"], item["category_id"]) for item in data
                if item.get("label") == "主分类" and type(item.get("category_id")) is int]
    except (ValueError, TypeError, KeyError, AttributeError):
        return []  # Unfiltered library pages work without the classification index.


def library_page(query):
    try:
        data = source.api_data(source.SITE + "/api/author/library/book_list/v0/", {
            "page_count": 18, "book_type": -1, "sort": 1, **query,
        })
        return [book["book_id"] for book in data["book_list"]
                if source.ID.fullmatch(str(book.get("book_id", "")))]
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


@lru_cache(maxsize=2)
def category_index(gender, cycle):
    return categories(gender)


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


def harvest(db, topics, now, turn, premium):
    pages = list(WORKERS.map(library_page, queries(topics, now // REFRESH, turn, premium)))
    if all(page is None for page in pages):
        raise ValueError("番茄书库暂时无法连接，请稍后重试。")
    # Interleave before deduplication so a single busy category cannot fill the pool.
    ids = dict.fromkeys(str(i) for group in zip_longest(*(p or [] for p in pages))
                        for i in group if i)
    new, returning = [], []
    for ident in ids:
        prior = db.execute("SELECT expires FROM books WHERE id=?", (ident,)).fetchone()
        if not prior:
            new.append(ident)
        elif prior[0] + COOLDOWN <= now:
            returning.append(ident)
    selected = new[:20] + returning[:1]
    records = list(WORKERS.map(metadata, selected))
    if selected and not any(records):
        raise ValueError("暂时无法读取番茄作品信息，请稍后重试。")
    added = 0
    for ident, row in zip(selected, records):
        if not row or (ident in returning and added < 19):
            continue
        # Stagger the exits without resetting the clock on subsequent chapter updates.
        expires = now + (3 + int(ident) % 5) * DAY
        row.update(enteredAt=now * 1000, expiresAt=expires * 1000)
        db.execute("INSERT OR REPLACE INTO books VALUES(?,?,?)",
                   (ident, expires, json.dumps(row, ensure_ascii=False)))
        added += 1
    return added


def catalog(topics=None, *, more=False, premium=False):
    topics = [s for s in topics[:5] if isinstance(s, str)] if isinstance(topics, list) else []
    DATABASE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with LOCK, closing(sqlite3.connect(DATABASE)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS books(id TEXT PRIMARY KEY, expires INTEGER, body TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS refresh(cycle INTEGER, turn INTEGER)")
        now = int(time.time())
        cycle = now // REFRESH
        # Keep only an ID and expiry for retired books, including those never displayed.
        db.execute("UPDATE books SET body=NULL WHERE expires<=? AND body IS NOT NULL", (now,))
        db.commit()
        previous, turn = db.execute("SELECT cycle,turn FROM refresh").fetchone() or (-1, 0)
        if previous != cycle:
            turn = 0
        if more or not turn:
            try:
                for _ in range(2):
                    added = harvest(db, topics, now, turn, premium)
                    turn += 1
                    if added:
                        break
                db.execute("DELETE FROM refresh")
                db.execute("INSERT INTO refresh VALUES(?,?)", (cycle, turn))
                db.commit()
            except ValueError:
                if more or not db.execute("SELECT 1 FROM books WHERE body IS NOT NULL").fetchone():
                    raise
        rows = [json.loads(body) for body, in db.execute("SELECT body FROM books WHERE body IS NOT NULL")]
        return {"rows": rows, "refreshAt": (cycle + 1) * REFRESH * 1000}
