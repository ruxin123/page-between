"""Local recommendation decisions and confirmed impressions, independent of the disposable catalog."""
import json
import sqlite3
import threading
import time
from contextlib import closing

from paths import DATA
from storage import load

DAY = 86_400_000
LOCK = threading.RLock()
LEASES = {}
KIND = ("signals", "history", "rules", "reading")


def key(kind, row):
    if kind == "rules":
        if row.get("kind") not in ("author", "category") or not isinstance(row.get("name"), str) or not row["name"]:
            raise ValueError("推荐规则无效。")
        return row["kind"] + ":" + row["name"]
    ref = row.get("ref")
    if not isinstance(ref, str) or not ref.startswith("fanqie:") or len(ref) > 128:
        raise ValueError("作品标识无效。")
    return ref


def put(db, kind, row):
    db.execute("INSERT OR REPLACE INTO entries VALUES(?,?,?)",
               (kind, key(kind, row), json.dumps(row, ensure_ascii=False)))


def get(db, kind, ref):
    result = db.execute("SELECT body FROM entries WHERE kind=? AND id=?", (kind, ref)).fetchone()
    return json.loads(result[0]) if result else None


def migrate(db, now):
    db.execute("CREATE TABLE IF NOT EXISTS entries(kind TEXT, id TEXT, body TEXT, PRIMARY KEY(kind,id))")
    db.execute("CREATE TABLE IF NOT EXISTS meta(revision INTEGER, cleaned INTEGER)")
    if db.execute("SELECT 1 FROM meta").fetchone():
        return
    state = load(DATA / "state.json", {})
    old = state.get("fanqieFeed") or {}
    if old.get("version", 1) > 2:
        raise ValueError("请更新页间后再恢复推荐记录。")
    for kind in KIND:
        for row in reversed(old.get(kind, [])):
            if isinstance(row, dict) and (kind == "rules" or str(row.get("ref")).startswith("fanqie:")):
                if kind == "signals" and row.get("action") not in ("view", "like", "hide"):
                    continue
                put(db, kind, {"at": now, **row})
    for ref in dict.fromkeys(old.get("recent", []) + old.get("premiumRecent", [])):
        if isinstance(ref, str) and ref.startswith("fanqie:"):
            put(db, "history", {"ref": ref, "at": now, "until": now+90*DAY, "count": 0})
    for book in load(DATA / "library.json", {}).get("books", []):
        ref = book.get("sourceRef") or ""
        if not ref.startswith("fanqie:") or book.get("deletedAt") or get(db, "reading", ref):
            continue
        pos = state.get("positions", {}).get(book["id"], {})
        put(db, "reading", {"ref": ref, "at": now, "progress": pos.get("progress", 0)})
    db.execute("INSERT INTO meta VALUES(1,0)")


def snapshot(db, now):
    rev, cleaned = db.execute("SELECT revision, cleaned FROM meta").fetchone()
    data = {"version": 2, "revision": rev, **{k: [] for k in KIND}}
    for kind, ident, body in db.execute("SELECT kind,id,body FROM entries"):
        row = json.loads(body)
        age = now - row["at"]
        if ((kind == "rules" and row.get("until", now+1) <= now)
                or (kind == "history" and age > 365*DAY)
                or (kind == "signals" and row.get("action") == "view" and age > 60*DAY)):
            if now - cleaned >= DAY:
                db.execute("DELETE FROM entries WHERE kind=? AND id=?", (kind, ident))
        else:
            data[kind].append(row)
    if now-cleaned >= DAY:
        db.execute("UPDATE meta SET cleaned=?", (now,))
    for kind in KIND:
        data[kind].sort(key=lambda row: row["at"], reverse=True)
    return data


def exposure(db, row, now):
    ref = key("history", row)
    prior = get(db, "history", ref) or {}
    if prior.get("until", 0) > now:
        return False
    count = prior.get("count", 0) + 1
    put(db, "history", {"ref": ref, "at": now, "count": count, "category": row.get("category", ""),
                        "until": now + (180 if count >= 3 else 90)*DAY})
    LEASES.pop(ref, None)
    return True


def apply(db, payload, now):
    op = payload.get("op")
    owner = payload.get("owner")
    for ref, (_, expires) in list(LEASES.items()):
        if expires <= now:
            LEASES.pop(ref)
    if op == "snapshot":
        result = snapshot(db, now)
        if owner:
            for book in result["reading"]:
                book.pop("read", None)
            result["reserved"] = [ref for ref, (token, _) in LEASES.items() if token != owner]
        return result
    if not isinstance(owner, str) or not owner:
        raise ValueError("推荐会话无效。")
    if op == "release":
        for ref in payload.get("refs", list(LEASES)):
            if ref in LEASES and LEASES[ref][0] == owner:
                LEASES.pop(ref)
        return {}
    if op == "reserve":
        unavailable = []
        for ref in payload["refs"]:
            key("history", {"ref": ref})
            decision = get(db, "signals", ref) or {}
            if ((ref in LEASES and LEASES[ref][0] != owner)
                    or (get(db, "history", ref) or {}).get("until", 0) > now
                    or decision.get("action") in ("like", "hide")):
                unavailable.append(ref)
        if not unavailable:
            for ref in payload["refs"]:
                LEASES[ref] = (owner, now+15*60*1000)
        return {"unavailable": unavailable}
    if op == "seen":
        changed = [exposure(db, row, now) for row in payload["rows"]]
        if not any(changed):
            return {}
    elif op == "reading":
        info = payload["row"]
        ref = key("reading", info)
        row = get(db, "reading", ref) or {"ref": ref, "at": now, "progress": 0}
        for name in ("category", "tags"):
            if info.get(name):
                row[name] = info[name]
        index, chapters = info.get("index"), info.get("total")
        if type(index) is int and type(chapters) is int and 1 <= index <= chapters:
            read = row.setdefault("read", [])
            if index in read:
                return {}
            read.append(index)
            row.update(at=now, progress=max(row["progress"] or 0, len(read)/chapters))
        put(db, "reading", row)
    elif op in ("signals", "rules"):
        row = payload["row"]
        if type(row.get("at", now)) is not int:
            raise ValueError("推荐记录时间无效。")
        if op == "rules" and row.get("kind") == "category" and not payload.get("remove"):
            if type(row.get("until")) is not int:
                raise ValueError("请选择题材偏好期限。")
        ident = key(op, row)
        previous = get(db, op, ident)
        if "expected" in payload and (previous or {}).get("event") != payload["expected"]:
            raise ValueError("这条偏好已经更改。")
        if payload.get("remove"):
            db.execute("DELETE FROM entries WHERE kind=? AND id=?", (op, ident))
        else:
            if op == "signals":
                if row.get("action") not in ("view", "like", "hide"):
                    raise ValueError("推荐操作无效。")
                if (row["action"] == "view" and previous and "expected" not in payload
                        and (previous["action"] != "view" or now - previous["at"] <= 60 * DAY)):
                    return {}
                prior = get(db, "history", ident)
                if prior:
                    put(db, "history", {**prior, "count": 0})
            put(db, op, {**row, "at": row.get("at", now)})
    else:
        raise ValueError("推荐操作无效。")
    db.execute("UPDATE meta SET revision=revision+1")
    return {}


def call(payload):
    now = int(time.time()*1000)
    DATA.mkdir(parents=True, exist_ok=True)
    with LOCK, closing(sqlite3.connect(DATA / "fanqie-feed.sqlite")) as db, db:
        migrate(db, now)
        return apply(db, payload, now)


def backup_state(state):
    if (DATA / "fanqie-feed.sqlite").exists():
        state["fanqieFeed"] = call({"op": "snapshot"})
    return state
