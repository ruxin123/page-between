"""Search the Fanqie catalog and package a complete directory snapshot as EPUB."""

import hashlib
import json
import re
import threading
import time
from collections import deque
from collections.abc import MutableMapping
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import closing, nullcontext
from html import escape
from io import BytesIO
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

import requests
from lxml import etree
from PIL import Image

from paths import CACHE
from storage import load, save
from vendor.fanqie_app import (
    AppApiError,
    FanqieAppApi,
    MissingChapterData,
    parse_chapter_xhtml,
)
from vendor.fanqie_titles import FONT_MAP

SITE = "https://fanqienovel.com"
CHAPTER_API = "https://biek.top/api/fq.php"
SEARCH = "https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/"
SHARE_PAGE = "https://api.fqnovel.com/novel_ug/share/landing_page"
PREFIX = "fanqie:"
ID = re.compile(r"[0-9]{15,24}")
INVALID_TEXT = re.compile(
    r"[\u0000-\u0008\u000B\u000C\u000E-\u001F\uE000-\uF8FF\uFFFD\uFFFE\uFFFF]"
)
XHTML = "http://www.w3.org/1999/xhtml"
OPF = {"o": "http://www.idpf.org/2007/opf", "dc": "http://purl.org/dc/elements/1.1/"}
FACTS = ThreadPoolExecutor(max_workers=4)
CHAPTERS_PER_BOOK = 8
# This service returns HTTP 200 with no body under parallel load. Share its
# budget between books without serializing reads from the official site.
CONTENT_SLOTS = threading.BoundedSemaphore(2)
CDN = re.compile(
    r"p[0-9]+-(?:tt|novel(?:-sign)?|reading-sign)\.(?:byteimg\.com|bytecdn\.cn|fqnovelpic\.com)"
)


# Each download worker keeps its own HTTPS connections across paragraphs.
_connections = threading.local()


def init_download_session():
    _connections.session = requests.Session()


CHAPTER_POOL = ThreadPoolExecutor(
    max_workers=12, thread_name_prefix="fanqie", initializer=init_download_session
)


def _get(url, **kwargs):
    session = getattr(_connections, "session", None)
    if session is None:
        return requests.get(url, **kwargs)
    session.cookies.clear()
    return session.get(url, **kwargs)


def fetch(url, params=None, *, timeout=15):
    try:
        response = _get(
            url,
            params=params,
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=timeout,
            allow_redirects=False,
        )
        if response.status_code != 200:
            raise ValueError(f"番茄书源暂不可用（HTTP {response.status_code}）。")
        return response
    except requests.RequestException:
        raise ValueError("无法连接番茄书源，请稍后重试。") from None


def api_data(url, params, *, data_type=dict):
    try:
        payload = fetch(url, params).json()
    except requests.exceptions.JSONDecodeError:
        raise ValueError("番茄书源返回了无法读取的数据。") from None
    if (
        not isinstance(payload, dict)
        or payload.get("code") != 0
        or not isinstance(payload.get("data"), data_type)
    ):
        raise ValueError("番茄书源未返回有效数据，请稍后重试。")
    return payload["data"]


def title_text(value):
    return value if isinstance(value, str) else ""


def cover_link(value):
    value = title_text(value)
    if len(value) > 2048:
        return ""
    try:
        link = urlsplit(value)
        return value if link.scheme == "https" and CDN.fullmatch(link.netloc) else ""
    except ValueError:
        return ""


def cover_image(url):
    if not cover_link(url):
        raise ValueError("封面地址无效。")
    try:
        with _get(
            url, stream=True, timeout=8, allow_redirects=False
        ) as response:
            mime = response.headers.get("Content-Type", "").split(";", 1)[0].strip()
            if response.status_code != 200 or mime not in {
                "image/jpeg",
                "image/png",
                "image/webp",
            }:
                raise ValueError("封面暂不可用。")
            data = bytearray()
            for chunk in response.iter_content(64 * 1024):
                data.extend(chunk)
                if len(data) > 2 * 1024 * 1024:
                    raise ValueError("封面文件过大。")
            if not data:
                raise ValueError("封面文件无效。")
            return mime, bytes(data)
    except (requests.RequestException, OSError):
        raise ValueError("封面暂不可用。") from None


def word_count(value):
    text = str(value)
    return int(text) if re.fullmatch(r"[1-9][0-9]{0,9}", text) else None


def rating_text(value):
    score = str(value).strip()
    return (
        score if re.fullmatch(r"(?:[1-9](?:\.\d{1,2})?|10(?:\.0{1,2})?)", score) else ""
    )


def serial_status(value):
    return {"0": False, "1": True}.get(str(value))


def page_state(path, *, rank=False, params=None):
    html = fetch(SITE + path, params).text
    data = (
        html.partition("window.__INITIAL_STATE__=")[2].split("</script>", 1)[0].lstrip()
    )
    if rank:
        # The official rank page occasionally serializes undefined JavaScript fields.
        data = re.sub(
            r'"(?:\\.|[^"\\])*"|\bundefined\b',
            lambda m: "null" if m[0] == "undefined" else m[0],
            data,
        )
    state, _ = json.JSONDecoder().raw_decode(data)
    return state, "dc027189e0ba4cd.woff" in html


# The writer-page URL uses the public user ID, not the longer publishing account ID.
WRITER_ID = re.compile(r"[1-9][0-9]{0,23}")
WRITERS = CACHE / "fanqie-writers.json"
WRITER_LOCK = threading.Lock()


def writer_names(name, ident=None):
    """Remember only verified public bylines and their profile links."""
    if not name or INVALID_TEXT.search(name) or (ident is not None and not WRITER_ID.fullmatch(ident)):
        return
    try:
        with WRITER_LOCK:
            names = load(WRITERS, {})
            if ident is None:
                return names.get(name)
            if names.get(name) != ident:
                names[name] = ident
                save(WRITERS, dict(list(names.items())[-5000:]))
    except (OSError, ValueError, AttributeError):
        pass  # The disposable index must not block a book or author page.


def writer_text(value):
    text = title_text(value).translate(FONT_MAP).strip()
    return "" if INVALID_TEXT.search(text) else text


def writer_info(ident, data):
    name = writer_text(data.get("username") or data.get("name"))
    if not name or not data.get("author_id"):
        raise ValueError("未找到这位作者。")
    writer_names(name, ident)
    return {"id": ident, "name": name, "avatar": cover_link(data.get("avatar")),
            "description": writer_text(data.get("description")),
            "fans": writer_text(data.get("fans_count")) + writer_text(data.get("fans_count_unit"))}


def writer_books(ident, cursor=None):
    if not isinstance(ident, str) or not WRITER_ID.fullmatch(ident):
        raise ValueError("作者标识无效。")
    if cursor is not None and (not isinstance(cursor, str) or not re.fullmatch(r"[1-9][0-9]{0,5}", cursor)):
        raise ValueError("作品页码无效。")
    index = int(cursor or 0)
    try:
        if index:
            listing = api_data(SITE + "/api/writer/book_list", {"id": ident, "page_index": index})
        else:
            state, _ = page_state("/author-page/" + ident, rank=True)
            info = writer_info(ident, state["author"]["userInfo"])
            listing = state["author"]["bookListRes"]
        total = int(listing["total_count"])
        books = listing["book_list"]
        if not isinstance(books, list) or total < 0:
            raise ValueError
        rows = {}
        for book in books:
            if not isinstance(book, dict):
                continue
            book_id = str(book.get("book_id"))
            title = writer_text(book.get("book_name"))
            if not ID.fullmatch(book_id) or not title:
                continue
            size = writer_text(book.get("word_number")).replace(",", "")
            if re.fullmatch(r"[0-9]{1,10}(?:\.[0-9]{1,4})?", size):
                size = int(float(size) * (10000 if book.get("word_number_unit") == "万" else 1))
            rows[book_id] = {
                "ref": PREFIX + book_id, "title": title, "format": "epub",
                "category": writer_text(book.get("category")).strip("·").split("·")[0],
                "cover": cover_link(book.get("thumb_uri")), "words": word_count(size),
                "serial": serial_status(book.get("creation_status")),
                "rating": rating_text(book.get("changdu_profile_score")),
            }
        if not rows and total > index * 10:
            raise ValueError
        result = {"rows": list(rows.values()), "total": total,
                  "next_cursor": str(index+1) if total > (index+1)*10 else None}
        if not index:
            result["author"] = info
        return result
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ValueError("暂时无法读取作者作品，请重试。") from None


def lookup_writer(query, ref=None):
    """Only use an exact, confirmed pen name. A matching title alone is insufficient."""
    ident = writer_names(query)
    if not ident and isinstance(ref, str) and ref.startswith(PREFIX) and ID.fullmatch(ref[len(PREFIX):]):
        try:
            page = details(ref)
            if page["author"] == query:
                ident = page.get("writerId")
        except ValueError:
            pass
    try:
        if not ident:
            result = fetch(SITE + "/api/author/search/search_book/v1", {
                "filter": "127,127,127,127", "query_word": query, "query_type": 0,
                "page_index": 0, "page_count": 10,
            }, timeout=4).json()["data"]
            author = result.get("author_data") or result.get("author_info") or result.get("author") or {}
            ident = str(author.get("user_id") or author.get("id") or "")
        if isinstance(ident, str) and WRITER_ID.fullmatch(ident):
            info = writer_info(ident, api_data(SITE + "/api/writer/info", {"id": ident}))
            if info["name"] == query:
                return info
    except (ValueError, KeyError, TypeError, AttributeError):
        pass  # Writer lookup is optional and independent of the book results.


def search(query, cursor=None):
    link = urlsplit(query) if query.startswith(("https://", "http://")) else None
    if link:
        writer = re.fullmatch(r"/author-page/([1-9][0-9]{0,23})/?", link.path)
        if writer and link.netloc in {"fanqienovel.com", "www.fanqienovel.com"}:
            return writer_books(writer[1])
        match = re.fullmatch(r"/page/([0-9]{15,24})/?", link.path)
        if link.netloc not in {"fanqienovel.com", "www.fanqienovel.com"} or not match:
            raise ValueError("请输入书名、笔名或番茄官网的作品页、作者页链接。")
        return {"rows": [rated_details(PREFIX + match[1])]}
    if len(query) > 100:
        raise ValueError("番茄搜索最多支持 100 个字符。")
    if cursor is not None and (
        not isinstance(cursor, str) or not re.fullmatch(r"[0-9]{1,4}", cursor)
    ):
        raise ValueError("番茄搜索页码无效。")
    offset = int(cursor or 0)
    data = api_data(SEARCH, {"aid": "1967", "q": query, "offset": offset})
    if not isinstance(data.get("ret_data"), list):
        raise ValueError("番茄书源未返回搜索结果，请稍后重试。")
    results = {}
    for book in data["ret_data"]:
        if not isinstance(book, dict):
            continue
        ident = title_text(book.get("book_id"))
        title = title_text(book.get("book_name") or book.get("title"))
        if ID.fullmatch(ident) and title:
            results[ident] = {
                "ref": PREFIX + ident,
                "title": title,
                "author": title_text(book.get("author")),
                "format": "epub",
                "rating": rating_text(book.get("score")),
                "cover": cover_link(book.get("thumb_url")),
                "category": title_text(book.get("category")),
                "serial": serial_status(book.get("creation_status")),
            }
    more = str(data.get("has_more")).lower() in {"1", "true"}
    next_offset = str(data.get("offset", ""))
    next_cursor = (
        next_offset
        if more
        and re.fullmatch(r"[0-9]{1,4}", next_offset)
        and int(next_offset) > offset
        else None
    )
    return {"rows": list(results.values()), "next_cursor": next_cursor}


def details(ref):
    ident = ref.removeprefix(PREFIX)
    if not ID.fullmatch(ident):
        raise ValueError("番茄作品标识无效。")
    try:
        state, mapped = page_state(f"/page/{ident}")
        page = state["page"]
        if str(page["bookId"]) != ident:
            raise ValueError
        title = title_text(page["bookName"]).strip()
        author = title_text(page.get("authorName") or page.get("author"))
        description = title_text(page.get("abstract"))
        if mapped:
            title, author, description = (
                text.translate(FONT_MAP) for text in (title, author, description)
            )
        chapter_count = int(page["chapterTotal"])
        if not title or INVALID_TEXT.search(title) or chapter_count < 1:
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise ValueError("番茄未返回有效的作品详情。") from None
    writer_id = str(page.get("authorId") or "")
    writer_names(author, writer_id)
    return {
        "ref": ref,
        **({"writerId": writer_id} if WRITER_ID.fullmatch(writer_id) else {}),
        "title": title,
        "author": author if not INVALID_TEXT.search(author) else "",
        "format": "epub",
        "description": description if not INVALID_TEXT.search(description) else "",
        "chapter_count": chapter_count,
        "words": word_count(page.get("wordNumber")),
        "cover": cover_link(page.get("thumbUrl") or page.get("thumbUri")),
        "serial": serial_status(page.get("creationStatus")),
    }


def share_metadata(ref):
    ident = ref.removeprefix(PREFIX)
    try:
        result = fetch(
            SHARE_PAGE,
            {
                "aid": 1967,
                "book_id": ident,
                "series_id": 0,
                "share_type": 11,
                "performance_optimization": 1,
            },
            timeout=5,
        ).json()
        book = result["data"]["book_data"]
        if result.get("err_no") not in (None, 0) or not title_text(book.get("title")):
            return {}
    except (AttributeError, KeyError, TypeError, ValueError):
        return {}
    return book


def share_facts(ref):
    book = share_metadata(ref)
    fields = {
        "rating": rating_text(book.get("score")),
        "words": word_count(book.get("word_count")),
        "cover": cover_link(book.get("cover_url")),
        "serial": serial_status(book.get("creation_status")),
    }
    return {
        key: value for key, value in fields.items() if value is not None and value != ""
    }


def rated_details(ref):
    result = details(ref)
    if rating := share_facts(ref).get("rating"):
        result["rating"] = rating
    return result


def facts(refs):
    if (
        not isinstance(refs, list)
        or len(refs) > 10
        or any(
            not isinstance(ref, str)
            or not ref.startswith(PREFIX)
            or not ID.fullmatch(ref.removeprefix(PREFIX))
            for ref in refs
        )
    ):
        raise ValueError("作品标识无效。")

    def get(ref):
        fields = share_facts(ref)
        if not fields.get("words") or not fields.get("cover"):
            try:
                result = details(ref)
                fields = {
                    key: result[key] for key in ("words", "cover", "serial")
                } | fields
            except ValueError:
                pass
        return {"ref": ref, **fields} if fields else None

    return {"rows": [row for row in FACTS.map(get, dict.fromkeys(refs)) if row]}


MALL_BOARDS = {"recommend": "推荐榜", "finished": "完本榜", "peak": "巅峰榜"}
UGC = "https://api5-normal-sinfonlinec.fqnovel.com/reading/ugc/"


def mall_board(board):
    try:
        if board == "peak":
            books = fetch(SITE + "/api/author/misc/top_book_list/v1/", {"limit": 200, "offset": 0}).json()["book_list"]
        else:
            data = api_data(SITE + "/reading/bookapi/bookmall/cell/change/v:version/", {
                "aid": 1967, "iid": 0, "version_code": 73090, "update_version_code": 73090,
                "cell_gender": 1, "change_type": 1, "cell_id": "6800923207869136909",
                "cell_sub_id": 0 if board == "recommend" else 1, "offset": 0, "limit": 30,
            })
            cell = data["cell_view"]["cell_data"][0]
            if cell["cell_name"] != MALL_BOARDS[board]:
                raise ValueError
            books = cell["book_data"]
        rows = []
        for rank, book in enumerate(books, 1):
            ident = str(book.get("book_id"))
            title = title_text(book.get("book_name"))
            if not ID.fullmatch(ident) or not title:
                continue
            rows.append({
                "ref": PREFIX + ident, "rank": rank, "title": title, "format": "epub",
                "author": title_text(book.get("author")), "category": title_text(book.get("category")),
                "cover": cover_link(book.get("thumb_url")), "rating": rating_text(book.get("score")),
                "words": word_count(book.get("word_number")), "serial": serial_status(book.get("creation_status")),
                "audience": title_text(book.get("read_cnt_text") or book.get("sub_info")),
            })
        if not rows:
            raise ValueError
        return {"rows": rows, "categories": [], "next_offset": None}
    except (ValueError, KeyError, IndexError, AttributeError, TypeError):
        raise ValueError("暂时无法读取番茄" + MALL_BOARDS[board] + "，请重试或切换榜单。") from None


def comment_row(comment):
    user = comment.get("user_info") or {}
    # A single attachment can have several size/CDN variants.
    images = {}
    for url in comment.get("image_url") or []:
        if cover_link(url):
            images.setdefault(urlsplit(url).path.partition("~")[0], url)
    return {
        "name": title_text(user.get("user_name")) or "番茄读者",
        "author": comment.get("author") == 1 or user.get("is_author") is True,
        "text": title_text(comment.get("text")),
        "images": list(images.values()),
    }


def discussion_index(ref, chapter):
    data = api_data(UGC + "idea/list/v/", {
        "aid": 1967, "book_id": ref[len(PREFIX):], "item_id": chapter, "item_version": 0,
    })
    if "idea_data" not in data:
        raise ValueError("番茄没有返回段评索引。")
    return {int(i) for i, item in (data["idea_data"] or {}).items()
            if i.isdecimal() and int(item.get("idea_count", 0)) > 0}


def comments(ref, chapter, paragraph=None, offset=0, count=20):
    if (not isinstance(ref, str) or not ref.startswith(PREFIX) or not ID.fullmatch(ref[len(PREFIX):])
            or not isinstance(chapter, str) or not ID.fullmatch(chapter)
            or (paragraph is not None and (type(paragraph) is not int or not 0 <= paragraph <= 99999))
            or type(offset) is not int or not 0 <= offset <= 2147483647 or type(count) is not int or count < 1):
        raise ValueError("评论位置无效。")
    book = ref[len(PREFIX):]
    params = {"aid": 1967, "book_id": book, "item_id": chapter, "offset": offset, "count": min(count, 50)}
    if paragraph is None:
        path, items, total = "novel_comment/item/v2/", "comment", "comment_cnt"
    else:
        path, items, total = "idea/comment_list/v/", "comments", "count"
        params.update(para_index=paragraph, item_version=0, sort=1)
    try:
        data = api_data(UGC + path, params)
        count = int(data[total])
        quote = title_text(data.get("para_src_content"))
        rows = []
        for comment in data[items] or []:
            if str(comment["group_id"]) != chapter or str(comment["book_id"]) != book:
                continue
            position = (comment.get("comment_pos") or {}).get("start_para_index")
            if paragraph is not None and position is not None and str(position) != str(paragraph):
                continue
            rows.append({
                **comment_row(comment), "id": str(comment["comment_id"]),
                "time": word_count(comment.get("create_timestamp")),
                "likes": word_count(comment.get("digg_count")) or 0,
                "replyCount": word_count(comment.get("reply_count")) or 0,
                "replies": [comment_row(r) for r in (comment.get("detail_reply_list") or [])[:3]],
            })
        next_offset = int(data.get("next_offset") or 0)
        return {"count": count, "quote": quote, "rows": rows,
                "next": next_offset if data.get("has_more") and next_offset > offset else None}
    except (ValueError, KeyError, TypeError, AttributeError):
        raise ValueError("暂时无法读取番茄评论，请稍后重试。") from None


def discover(group, category, board, offset=0):
    if isinstance(board, str) and board in MALL_BOARDS:
        return mall_board(board)
    if (
        group not in {"0", "1"}
        or board not in {"1", "2"}
        or not isinstance(category, str)
        or not re.fullmatch(r"[0-9]{0,4}", category)
        or type(offset) is not int
        or not 0 <= offset <= 990
        or offset % 10
    ):
        raise ValueError("榜单分类无效。")
    suffix = f"/{group}_{board}" + (f"_{category}" if category else "")
    try:
        state, mapped = page_state(
            "/rank" + suffix, rank=True, params={"offset": offset} if offset else None
        )
        rank = state["rank"]
        choices = rank["rankCategoryTypeList"]["male" if group == "1" else "female"]
        categories = [
            {"id": choice["id"], "name": choice["name"]} for choice in choices
        ]
        names = {str(item["id"]): item["name"] for item in categories}
        rows = []
        for place, book in enumerate(rank.get("book_list") or [], start=offset + 1):
            ident = str(book["bookId"])
            title, author = title_text(book["bookName"]), title_text(book.get("author"))
            if mapped:
                title, author = title.translate(FONT_MAP), author.translate(FONT_MAP)
            if (
                ID.fullmatch(ident)
                and title
                and not INVALID_TEXT.search(title + author)
            ):
                rows.append(
                    {
                        "ref": PREFIX + ident,
                        "rank": place,
                        "title": title,
                        "author": author,
                        "format": "epub",
                        "cover": cover_link(book.get("thumbUri")),
                        "words": word_count(book.get("wordNumber")),
                        "serial": serial_status(book.get("creationStatus")),
                        "category": title_text(book.get("category"))
                        or names.get(str(book.get("curent_category_id") or category), ""),
                    }
                )
        total = word_count(rank.get("total_num")) or 0
        next_offset = (
            offset + 10
            if rows and offset + 10 < min(total, 1000)
            else 0
            if offset
            else None
        )
        return {"rows": rows, "categories": categories, "next_offset": next_offset}
    except (KeyError, TypeError, ValueError):
        raise ValueError("暂时无法读取番茄榜单，请重试。") from None


def paid(chapter):
    return any(
        str(chapter.get(field)).lower() in {"1", "true"}
        for field in ("needPay", "isPaidPublication", "isPaidStory")
    )


def directory(ident, expected, existing=()):
    data = api_data(f"{SITE}/api/reader/directory/detail", {"bookId": ident})
    try:
        names = data.get("volumeNameList") or []
        volumes = [
            (title_text(names[index]) if index < len(names) else "", volume)
            for index, volume in enumerate(data["chapterListWithVolume"])
            if volume
        ]
        chapters = [chapter for _, volume in volumes for chapter in volume]
        ids = [chapter["itemId"] for chapter in chapters]
        if (
            len(ids) < expected
            or len(set(ids)) != len(ids)
            or any(not isinstance(key, str) or not ID.fullmatch(key) for key in ids)
            or any(not title_text(chapter.get("title")).strip() for chapter in chapters)
        ):
            raise ValueError
    except (KeyError, TypeError, AttributeError, ValueError):
        raise ValueError("番茄目录不完整，请稍后重试。") from None
    if any(paid(chapter) for chapter in chapters if chapter["itemId"] not in existing):
        raise ValueError("目录含付费章节，当前无法整本导入。")
    return volumes, chapters


def chapter_body(xhtml):
    if not isinstance(xhtml, str) or not xhtml:
        return []
    if not re.search(r"<article\b", xhtml, re.I):
        # Some App chapters put their heading and paragraph blocks directly under body.
        page = etree.HTML(
            xhtml.encode(), parser=etree.HTMLParser(encoding="utf-8", no_network=True)
        )
        if page is None or not page.xpath("/html/body[h1/blk]/p[blk]"):
            return []
    _, paragraphs = parse_chapter_xhtml(xhtml)
    if any(INVALID_TEXT.search(line) for line in paragraphs):
        return []
    return paragraphs


def reader_paragraphs(content):
    # The website sometimes nests <p> tags or cuts the preview mid-paragraph.
    if not isinstance(content, str) or not content or "PGC_VOICE" in content:
        return []
    page = etree.HTML(
        content.encode(), parser=etree.HTMLParser(encoding="utf-8", no_network=True)
    )
    if page is None or page.xpath("//script|//form|//iframe"):
        return []
    lines = ["".join(p.itertext()).strip() for p in page.xpath("//body//p")]
    return [line for line in lines if line]


class PaidChapter(ValueError):
    pass


def _retry_chapter(request):
    for delay in (0, 2, 5):
        if delay:
            time.sleep(delay)
        try:
            result = request()
        except PaidChapter:
            raise
        except (KeyError, TypeError, AttributeError, ValueError):
            continue
        if result:
            return result
    return None


def reader_body(ident, item):
    def page():
        state, mapped = page_state(f"/reader/{item}")
        chapter = state["reader"]["chapterData"]
        return (chapter, mapped) if isinstance(chapter, dict) and chapter else None

    result = _retry_chapter(page)
    if not result:
        return []
    chapter, mapped = result
    if chapter.get("bookId") != ident or chapter.get("itemId") != item:
        return []
    if paid(chapter):
        raise PaidChapter("章节已转为付费，当前无法整本导入。")
    expected = word_count(chapter.get("chapterWordNumber"))
    if not expected:
        return []
    content = title_text(chapter.get("content"))
    body = reader_paragraphs(content.translate(FONT_MAP) if mapped else content)
    preview = re.sub(r"\s+", "", "".join(body))
    if not preview or INVALID_TEXT.search(preview):
        return []
    # The reported count can include the heading and whitespace.
    heading = len(title_text(chapter.get("title")))
    minimum = max(expected * 0.8, (expected - heading) * 0.96)
    if chapter.get("isChapterLock") is False and len(preview) >= minimum:
        return body

    # Retry only the unavailable source. Reuse the verified preview, and
    # release the slot during backoff so other chapters can make progress.
    return _retry_chapter(lambda: _complete_body(item, preview, minimum)) or []


def _complete_body(item, preview, minimum):
    with CONTENT_SLOTS:
        result = fetch(
            CHAPTER_API, {"action": "content", "item_id": item}, timeout=25
        ).json()
    if not isinstance(result, dict) or result.get("code") != 0:
        return []
    raw = title_text(result.get("content")).strip()
    if not re.search(r"</(?:html|body|article|p)>$", raw, re.I):
        return []
    body = reader_paragraphs(raw)
    full = re.sub(r"\s+", "", "".join(body))
    if (
        not full.startswith(preview[:64])
        or INVALID_TEXT.search(full)
        or len(full) < minimum
        or len(full) <= len(preview)
    ):
        return []
    return body


def download_reader(ident, items, received, progress, total):
    # One shared pool caps aggregate traffic. Only queue a small window per
    # book so a second download can start without waiting for the first book.
    pending = deque(items[CHAPTERS_PER_BOOK:])
    active = {
        CHAPTER_POOL.submit(reader_body, ident, item): item
        for item in items[:CHAPTERS_PER_BOOK]
    }
    misses = 0
    retried = set()
    try:
        while active:
            done, _ = wait(active, timeout=4, return_when=FIRST_COMPLETED)
            if not done:
                # A slow next request must not hold back a buffered reading window.
                progress(len(received), total)
            for future in done:
                item = active.pop(future)
                body = future.result()
                if body:
                    misses = 0
                    received[item] = body
                    progress(len(received), total)
                else:
                    misses += 1
                    if item not in retried:
                        # Revisit the gap after a short window of other chapters,
                        # so a gap at the start need not wait for the whole book.
                        retried.add(item)
                        pending.insert(min(len(pending), CHAPTERS_PER_BOOK), item)
            # One unavailable chapter must not abort the rest of a long book.
            # Pause refilling on a run of failures and let in-flight work settle.
            while misses < 3 and len(active) < CHAPTERS_PER_BOOK and pending:
                item = pending.popleft()
                active[CHAPTER_POOL.submit(reader_body, ident, item)] = item
    finally:
        for future in active:
            future.cancel()


def package_source(package):
    identifier = package.xpath(
        'string(o:metadata/dc:identifier[@id="book-id"])', namespaces=OPF
    )
    match = re.fullmatch(r"https://fanqienovel\.com/page/([0-9]{15,24})", identifier)
    ids = package.xpath("o:spine/o:itemref/@idref", namespaces=OPF)
    if (
        match
        and ids
        and all(item.startswith("c") and ID.fullmatch(item[1:]) for item in ids)
    ):
        serial = package.xpath(
            'string(o:metadata/o:meta[@property="pb:serial"])', namespaces=OPF
        )
        return {
            "sourceRef": PREFIX + match[1],
            "sourceSerial": serial_status(serial),
        }, [item[1:] for item in ids]
    return {}, []


def previous_snapshot(path):
    try:
        with ZipFile(path) as archive, archive.open("EPUB/book.opf") as resource:
            if archive.getinfo("EPUB/book.opf").file_size > 8 * 1024 * 1024:
                return {}, []
            package = etree.parse(
                resource, etree.XMLParser(resolve_entities=False, no_network=True)
            )
            return package_source(package.getroot())
    except (KeyError, OSError, BadZipFile, etree.XMLSyntaxError):
        return {}, []


class ChapterFiles(MutableMapping):
    """Persist out-of-order chapters independently; keep only their IDs in RAM."""

    def __init__(self, folder, ids):
        self.folder = folder
        self.saved = set()
        for item in ids:
            try:
                self[item]
            except (KeyError, ValueError, TypeError, FileNotFoundError):
                continue
            self.saved.add(item)

    @staticmethod
    def digest(item, body):
        return hashlib.sha256(json.dumps([item, body], ensure_ascii=False).encode()).hexdigest()

    def __getitem__(self, item):
        record = load(self.folder / f"{item}.json", None)
        if not isinstance(record, dict):
            raise KeyError(item)
        body = record.get("body")
        if (not isinstance(body, list) or not body
                or not all(isinstance(line, str) and line and not INVALID_TEXT.search(line) for line in body)
                or record.get("hash") != self.digest(item, body)):
            raise KeyError(item)
        return body

    def __setitem__(self, item, body):
        # storage.save fsyncs and atomically renames before progress advances.
        save(self.folder / f"{item}.json", {"body": body, "hash": self.digest(item, body)})
        self.saved.add(item)

    def __delitem__(self, item):
        (self.folder / f"{item}.json").unlink(missing_ok=True)
        self.saved.remove(item)

    def __iter__(self):
        return iter(self.saved)

    def __contains__(self, item):
        return item in self.saved

    def __len__(self):
        return len(self.saved)


def body_digest(body):
    return hashlib.sha256(re.sub(r"\s+", "", "".join(body)).encode()).digest()


def acquire(ref, destination, progress, *, checkpoint=None, previous=None):
    book = details(ref)
    ident = ref.removeprefix(PREFIX)
    local = []
    if previous:
        identity, local = previous_snapshot(previous)
        if identity.get("sourceRef") != ref:
            raise ValueError("无法识别书库里的番茄版本。")
    volumes, chapters = (
        directory(ident, book["chapter_count"], set(local))
        if local
        else directory(ident, book["chapter_count"])
    )
    remote = [chapter["itemId"] for chapter in chapters]
    if remote[: len(local)] != local:
        raise ValueError("番茄调整了旧章节的顺序，请保留当前版本。")
    ids = remote[len(local) :]
    if not ids:
        return None
    checkpoint = checkpoint if checkpoint is not None else {}
    if folder := checkpoint.get("folder"):
        save(folder / "task.json", {
            "title": book["title"], "ids": ids,
            "bookId": checkpoint.get("bookId"), "parse": checkpoint.get("parse", False),
        })
        received = ChapterFiles(folder, ids)
    else:
        if checkpoint.get("ids") != ids:
            checkpoint.clear()
            checkpoint.update(ids=ids, bodies={})
        received = checkpoint["bodies"]
    rejected = set()
    publish = checkpoint.get("publish")
    readable = 0
    last_publish = 0.0
    published = checkpoint.get("published", 0)
    readable_hashes = set()

    def advance(done, total):
        nonlocal readable, published, last_publish
        progress(done, total)
        if not publish or previous or done == total:
            return
        while readable < total and ids[readable] in received:
            digest = body_digest(received[ids[readable]])
            if digest in readable_hashes:
                break
            readable_hashes.add(digest)
            readable += 1
        if readable <= published:
            return
        # Publish the opening immediately. Batch later snapshots so long books
        # don't rebuild the EPUB and library for every individual chapter.
        if (published >= 5 and readable - published < max(5, published // 10)
                and time.monotonic() - last_publish < min(30, 4 + published / 80)):
            return
        prefix = []
        remaining = readable
        for name, volume in volumes:
            prefix.append((name, volume[:remaining]))
            remaining -= len(prefix[-1][1])
            if not remaining:
                break
        # No cover request on the critical path to opening the book.
        preview = write_epub(
            checkpoint["folder"] / "preview.epub", {**book, "cover": ""}, prefix, received
        )
        publish(preview, total)
        published = readable
        last_publish = time.monotonic()

    def receive(batch, result):
        for item in batch:
            if body := chapter_body(result.get(item)):
                received[item] = body
                rejected.discard(item)
            elif result.get(item):
                rejected.add(item)
        advance(len(received), len(ids))

    advance(len(received), len(ids))
    probes = list(dict.fromkeys([ids[0], ids[len(ids) // 2], ids[-1]]))
    # Give the first reading window priority over distant probes.
    order = ids[:CHAPTERS_PER_BOOK] + probes + ids if publish else probes + ids
    pending = [item for item in dict.fromkeys(order) if item not in received]
    if pending:
        download_reader(ident, pending, received, advance, len(ids))
    if len(received) < len(ids):
        try:
            with closing(FanqieAppApi(timeout=15, cache_path=None, max_devices=1)) as app:
                app.session.max_redirects = 0
                app.fetch_chapters(
                    [item for item in probes if item not in received],
                    ident,
                    on_batch=receive,
                    max_rounds=2,
                )
                if all(item in received for item in probes):
                    remaining = [item for item in ids if item not in received]
                    app.fetch_chapters(remaining, ident, on_batch=receive, max_rounds=2)
        except MissingChapterData:
            raise ValueError(
                f"番茄未返回章节正文，已取得 {len(received)} / {len(ids)} 章。"
                "请稍后重试。"
            ) from None
        except (AppApiError, OSError, ValueError):
            if received:
                raise ValueError(
                    f"番茄下载中断，已取得 {len(received)} / {len(ids)} 章。"
                ) from None
            raise ValueError("番茄正文暂不可用，请稍后重试。") from None
    pending_probes = set(probes) - received.keys()
    if pending_probes:
        issue = (
            "返回的抽查正文无法识别"
            if pending_probes & rejected
            else "未返回抽查章节的正文"
        )
        raise ValueError(
            f"番茄{issue}，已取得 {len(received)} / {len(ids)} 章。"
        )
    missing_ids = set(ids) - received.keys()
    missing = [
        chapter["title"] for chapter in chapters if chapter["itemId"] in missing_ids
    ]
    if missing:
        examples = "、".join(missing[:3])
        issue = "缺失或无法识别" if rejected & missing_ids else "缺少"
        raise ValueError(
            f"只取得 {len(received)} / {len(ids)} 章，{issue}《{examples}》等正文。"
        )
    first_seen = {}
    duplicates = set()
    for item in ids:
        digest = body_digest(received[item])
        if digest in first_seen:
            duplicates.update((first_seen[digest], item))
        else:
            first_seen[digest] = item
    if duplicates:
        for item in duplicates:
            del received[item]
        progress(len(received), len(ids))
        raise ValueError("番茄返回了重复的章节正文，请稍后重试。")
    destination.mkdir(parents=True, exist_ok=False)
    return write_epub(
        destination / "fanqie.epub", book, volumes, received, previous=previous
    )


def write_epub(path, book, volumes, bodies, *, previous=None):
    title, author = escape(book["title"]), escape(book["author"])
    ident = book["ref"].removeprefix(PREFIX)
    manifest = [
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
    ]
    spine, toc = [], []
    with (
        ZipFile(previous) if previous else nullcontext() as old,
        ZipFile(path, "w") as archive,
    ):

        def write(name, text, compression=ZIP_DEFLATED):
            archive.writestr(ZipInfo(name), text, compress_type=compression)

        write("mimetype", "application/epub+zip", 0)
        write(
            "META-INF/container.xml",
            '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        cover = None
        if old and "EPUB/cover.jpg" in old.namelist():
            cover = old.read("EPUB/cover.jpg")
        elif book.get("cover"):
            try:
                _, data = cover_image(book["cover"])
                with Image.open(BytesIO(data)) as image:
                    image.thumbnail((500, 750))
                    output = BytesIO()
                    image.convert("RGB").save(output, format="JPEG", quality=90)
                    cover = output.getvalue()
            except (ValueError, OSError, Image.DecompressionBombError):
                pass
        if cover:
            write("EPUB/cover.jpg", cover)
            manifest.append(
                '<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>'
            )
        for volume, chapters in volumes:
            links = []
            for chapter in chapters:
                item = chapter["itemId"]
                name, chapter_title = f"c{item}.xhtml", escape(chapter["title"])
                if old and item not in bodies:
                    write(f"EPUB/{name}", old.read(f"EPUB/{name}"))
                else:
                    paragraphs = "".join(
                        f"<p>{escape(line)}</p>" for line in bodies[item]
                    )
                    write(
                        f"EPUB/{name}",
                        f'<html xmlns="{XHTML}" xml:lang="zh"><head><title>{chapter_title}</title></head><body><h1>{chapter_title}</h1>{paragraphs}</body></html>',
                    )
                manifest.append(
                    f'<item id="c{item}" href="{name}" media-type="application/xhtml+xml"/>'
                )
                spine.append(f'<itemref idref="c{item}"/>')
                links.append(f'<li><a href="{name}">{chapter_title}</a></li>')
            listing = "".join(links)
            toc.append(
                f"<li><span>{escape(volume)}</span><ol>{listing}</ol></li>"
                if volume
                else listing
            )
        write(
            "EPUB/nav.xhtml",
            f'<html xmlns="{XHTML}" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh"><head><title>目录</title></head><body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>{"".join(toc)}</ol></nav></body></html>',
        )
        serial = book.get("serial")
        serial_meta = (
            f'<meta property="pb:serial">{int(serial)}</meta>'
            if serial is not None
            else ""
        )
        write(
            "EPUB/book.opf",
            f"""<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" prefix="pb: https://pagebetween.app/epub#">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">{SITE}/page/{ident}</dc:identifier><dc:title>{title}</dc:title>
<dc:creator>{author}</dc:creator><dc:language>zh</dc:language>
<meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>{serial_meta}</metadata>
<manifest>{"".join(manifest)}</manifest><spine>{"".join(spine)}</spine></package>""",
        )
    return path
