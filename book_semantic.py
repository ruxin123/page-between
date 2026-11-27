"""Local sentence search over the same passages and reading scope as book_index."""

import base64
import hashlib
import heapq
import json
import math
import sqlite3
import struct
import subprocess
import threading
import unicodedata
from contextlib import closing

import book_index
from paths import RUNTIME


BATCH = 640
MAX_CACHED = 100_000
INDEXING = threading.Lock()


def embed(language, texts):
    result = subprocess.run(
        [str(RUNTIME / "search-embedding")],
        input=json.dumps({"language": language, "texts": texts}, ensure_ascii=False),
        text=True, encoding="utf-8", capture_output=True, timeout=45, check=True,
    )
    response = json.loads(result.stdout)
    if response is None:
        return None, []
    return response["revision"], [
        base64.b64decode(value, validate=True) if value else b""
        for value in response["vectors"]
    ]


def windows(rows):
    group, length = [], 0
    for row in rows:
        text = row["text"]
        if group and (
            row["idx"] != group[0]["idx"] or row["kind"] != "text"
            or group[0]["kind"] != "text" or length + len(text) > 540
            or len(group) >= 4
        ):
            yield group[0], "\n".join(item["text"] for item in group)
            group, length = [], 0
        group.append(row)
        length += len(text)
    if group:
        yield group[0], "\n".join(item["text"] for item in group)


def related(book, query, *, position, previous_only, limit=16, build=True):
    if not query or not (RUNTIME / "search-embedding").is_file():
        return {"available": False, "results": [], "pending": False}
    language = "zh-Hans" if book.get("language", "").startswith("zh") else "en"
    try:
        revision, query_vectors = embed(language, [query])
        query_blob = query_vectors[0] if query_vectors else b""
        if not query_blob:
            return {"available": False, "results": [], "pending": False}
        unpack = struct.Struct(f"{len(query_blob)}b").unpack
        vector = unpack(query_blob)
        norm = math.sqrt(math.sumprod(vector, vector))
        model = f"{language}:{revision}:{len(vector)}"
        clause, args = book_index.search_scope(book, position, previous_only)
        book_index.ensure(book)
        path = book_index.CACHE / "book-index-v2" / (book["id"] + ".vectors.sqlite")
        best, needed, seen = [], {}, set()
        pending, limited = False, False

        def consider(row, text, blob, size):
            if not size or len(blob) != len(query_blob) or not norm:
                return
            score = math.sumprod(vector, unpack(blob)) / (norm * size)
            if score < 0.28:
                return
            item = (score, row["id"], row, text)
            if len(best) < limit:
                heapq.heappush(best, item)
            elif score > best[0][0]:
                heapq.heapreplace(best, item)

        with closing(sqlite3.connect(path, timeout=10)) as cache:
            cache.execute("CREATE TABLE IF NOT EXISTS vectors (model TEXT, hash BLOB, value BLOB, norm REAL, UNIQUE(model,hash))")
            cached = {
                digest: (blob, size) for digest, blob, size in cache.execute(
                    "SELECT hash,value,norm FROM vectors WHERE model=?", (model,)
                )
            }
            with closing(book_index.connection(book)) as index:
                rows = index.execute(
                    "SELECT * FROM chunks WHERE " + clause + " ORDER BY idx,ordinal,id",
                    args,
                )
                for row, body in windows(rows):
                    digest = hashlib.sha256(body.encode()).digest()
                    if digest in seen:
                        continue
                    if len(seen) >= MAX_CACHED:
                        limited = True
                        break
                    seen.add(digest)
                    if digest in cached:
                        consider(row, body, *cached[digest])
                    elif build and len(needed) < BATCH:
                        needed[digest] = (row, body)
                    else:
                        pending = True
            if needed and INDEXING.acquire(blocking=False):
                try:
                    found_revision, vectors = embed(language, [body for _, body in needed.values()])
                    if found_revision != revision or len(vectors) != len(needed):
                        raise ValueError("Sentence embedding model changed.")
                    records = []
                    for (digest, (row, body)), blob in zip(needed.items(), vectors):
                        values = unpack(blob) if blob else ()
                        size = math.sqrt(math.sumprod(values, values))
                        records.append((model, digest, blob, size))
                        consider(row, body, blob, size)
                    with cache:
                        cache.executemany("INSERT OR IGNORE INTO vectors VALUES (?,?,?,?)", records)
                        cache.execute(
                            "DELETE FROM vectors WHERE rowid IN "
                            "(SELECT rowid FROM vectors ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
                            (MAX_CACHED,),
                        )
                finally:
                    INDEXING.release()
            elif needed:
                pending = True
        return {
            "available": True,
            "pending": pending,
            "limited": limited,
            "results": [
                {**book_index.snapshot(book, row), "text": body}
                for _, _, row, body in sorted(best, reverse=True)
            ],
        }
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error, subprocess.SubprocessError):
        return {"available": False, "results": [], "pending": False}


def fuse(query, *rankings, limit=24):
    matches, scores = {}, {}
    for ranking in rankings:
        for index, entry in enumerate(ranking, 1):
            ident = entry["id"]
            if ident not in matches:
                matches[ident] = entry
            scores[ident] = scores.get(ident, 0) + 1 / (40 + index)
    normalized = unicodedata.normalize("NFKC", query).casefold()
    numbered = {label.casefold() for _, label in book_index.references(query)}

    def rank(ident):
        entry = matches[ident]
        return (
            entry["label"].casefold() in numbered if entry["label"] else False,
            normalized in unicodedata.normalize("NFKC", entry["text"]).casefold(),
            scores[ident],
        )

    return [matches[ident] for ident in sorted(scores, key=rank, reverse=True)[:limit]]
