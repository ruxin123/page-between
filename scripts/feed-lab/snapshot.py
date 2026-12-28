"""Read only the local fields used for an offline feed comparison. Pipe directly to replay.mjs."""
import json
import sqlite3
import sys
import time
from pathlib import Path
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from paths import DATA, CACHE


def snapshot():
    now = int(time.time()*1000)
    state = json.loads((DATA/"state.json").read_text())
    library = json.loads((DATA/"library.json").read_text())
    books = [{"ref": b["sourceRef"], "title": b["title"], "author": b.get("author"),
              "category": b.get("category"), "progress": state.get("positions", {}).get(b["id"], {}).get("progress")}
             for b in library["books"] if (b.get("sourceRef") or "").startswith("fanqie:") and not b.get("deletedAt")]
    feed = state.get("fanqieFeed", {})
    prefs = DATA / "fanqie-feed.sqlite"
    if prefs.exists():
        feed = {name: [] for name in ("history", "signals", "rules", "reading")}
        with closing(sqlite3.connect(prefs.as_uri()+"?mode=ro", uri=True)) as db:
            for kind, body in db.execute("SELECT kind,body FROM entries"):
                row = json.loads(body)
                if row.get("action") != "view" or now - row["at"] <= 60*86400000:
                    feed[kind].append(row)
    if "history" in feed:
        feed["signals"].sort(key=lambda row: row["at"], reverse=True)
        feed["recent"] = [r["ref"] for r in feed["history"] if r["until"] > now]
        feed["premiumRecent"] = feed["recent"]
        reading = {r["ref"]: r for r in feed.pop("reading", [])}
        for book in books:
            book.update({k:v for k,v in reading.get(book["ref"], {}).items() if k != "read"})
        del feed["history"]
    db = sqlite3.connect((CACHE/"fanqie-catalog.sqlite").as_uri()+"?mode=ro", uri=True)
    try:
        rows = [json.loads(r[0]) for r in db.execute(
            "SELECT body FROM books WHERE expires>? AND body IS NOT NULL", (now/1000,))]
    finally:
        db.close()
    fields = ("ref", "title", "author", "category", "rating", "enteredAt", "expiresAt")
    return dict(now=now, state=feed, books=books,
                rows=[{k: row.get(k) for k in fields} for row in rows])


if __name__ == "__main__":
    json.dump(snapshot(), sys.stdout)
