"""arXiv metadata and direct, on-demand PDF downloads for the local reader."""
import re
import threading
import time
from collections import OrderedDict
from urllib.parse import unquote
from xml.etree import ElementTree as ET

import requests

PREFIX = "arxiv:"
ID = re.compile(r"(?:\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-zA-Z][a-zA-Z.-]*/\d{7})(?:v[1-9]\d*)?", re.ASCII)
HEADERS = {"User-Agent": "PageBetween/1.0 (https://github.com/ruxin123/page-between)"}
ATOM = "https://export.arxiv.org/api/query"
DOIS = "https://api.datacite.org/dois"
PAGE = 10
LIMIT = 200 * 1024 * 1024
FIELDS = {"all": "all", "title": "ti", "author": "au"}
_api_lock = threading.Lock()
_next_request = 0
_cache_lock = threading.Lock()
_cache = OrderedDict()


def identifier(text):
    text = unquote((text or "").strip()).split("#")[0].split("?")[0].rstrip("/")
    text = re.sub(r"^(?:(?:https?://)?(?:www\.|export\.)?arxiv\.org/(?:abs|pdf|html)/|(?:https?://doi\.org/)?10\.48550/arxiv\.|arxiv:\s*)", "", text, flags=re.I)
    text = text.removesuffix(".pdf")
    return text if ID.fullmatch(text) else None


def paper_id(ref):
    if not isinstance(ref, str) or not ref.startswith(PREFIX) or not ID.fullmatch(ref[len(PREFIX):]):
        raise ValueError("arXiv 论文编号无效。")
    return ref[len(PREFIX):]


def cached(key, load):
    # Cache result pages as well as individual records so a detail click and
    # a subsequent download do not consume two more API requests.
    with _cache_lock:
        entry = _cache.get(key)
        if entry and entry[0] > time.monotonic():
            return entry[1]
    value = load()
    with _cache_lock:
        expiry = time.monotonic() + 900
        for record in value["rows"]:
            _cache[record["ref"]] = (expiry, {"rows": [record]})
        _cache[key] = (expiry, value)
        while len(_cache) > 512:
            _cache.popitem(last=False)
    return value


def clean(text):
    return " ".join((text or "").split())


def paper(ident, title, authors, abstract, categories, date):
    return {"ref": PREFIX + ident, "title": clean(title), "format": "pdf",
            "author": ", ".join(clean(a) for a in authors if a), "description": clean(abstract),
            "categories": categories, "published": (date or "")[:10]}


def parse_feed(data):
    feed = ET.fromstring(data)
    if feed.tag != "{http://www.w3.org/2005/Atom}feed":
        raise ValueError("arXiv 数据格式异常。")
    rows = []
    for item in feed.findall("{*}entry"):
        ident = identifier(item.findtext("{*}id", ""))
        if not ident or not item.findtext("{*}title"):
            raise ValueError("arXiv 未能识别该检索式。")
        categories = [tag.get("term") for tag in item.findall("{*}category") if tag.get("term")]
        rows.append(paper(ident, item.findtext("{*}title"),
                          [a.text for a in item.findall("{*}author/{*}name")],
                          item.findtext("{*}summary"), categories, item.findtext("{*}published")))
    return rows, int(feed.findtext("{*}totalResults", str(len(rows))))


def atom(params):
    global _next_request
    # arXiv legacy APIs require a single connection, at least 3 seconds apart.
    with _api_lock:
        delay = _next_request - time.monotonic()
        if delay > 3.1:
            raise ValueError("arXiv 请求过于频繁，请稍后再试。")
        if delay > 0:
            time.sleep(delay)
        try:
            response = requests.get(ATOM, params=params, headers=HEADERS, timeout=(5, 10))
            if response.status_code == 429:
                wait = response.headers.get("Retry-After", "")
                _next_request = time.monotonic() + (int(wait) if wait.isdecimal() else 60)
            response.raise_for_status()
            return parse_feed(response.content)
        finally:
            _next_request = max(_next_request, time.monotonic() + 3)


def datacite(query, field, category, latest, start, ident):
    # arXiv registers its DOIs with DataCite. Only accept arXiv records.
    params = {"prefix": "10.48550", "page[size]": PAGE, "page[number]": start // PAGE + 1,
              "fields[dois]": "titles,creators,descriptions,subjects,dates,url,publicationYear",
              "sort": "-created" if latest or not query else "relevance"}
    terms = []
    if ident:
        terms.append('doi:"10.48550/arxiv.' + re.sub(r"v\d+$", "", ident) + '"')
    elif query:
        # DataCite commonly indexes authors surname first, with a comma.
        names = " AND ".join('creators.name:"' + word + '"' for word in query.replace(",", " ").split())
        if field == "author" and names:
            terms.append(names)
        elif field == "all" and " " in query and names:
            terms.append(f'("{query}" OR ({names}))')
        else:
            terms.append(('titles.title:' if field == "title" else "") + '"' + query + '"')
    if category and not ident:
        terms.append('subjects.subject:"' + category + '"')
    if terms:
        params["query"] = " AND ".join(terms)
    response = requests.get(DOIS, params=params, headers=HEADERS, timeout=(5, 15))
    response.raise_for_status()
    payload = response.json()
    rows = []
    for record in payload["data"]:
        if not record["id"].lower().startswith("10.48550/arxiv."):
            continue
        item = record["attributes"]
        key = identifier(item.get("url", "")) or identifier(record["id"])
        if not key or not item.get("titles"):
            continue
        if ident and key.lower() != re.sub(r"v\d+$", "", ident).lower():
            continue
        dates = [d for d in item.get("dates", []) if d.get("dateType") == "Submitted"]
        version = re.search(r"v\d+$", ident or "")
        if version and (not dates or dates[-1].get("dateInformation") != version.group()):
            raise ValueError("请稍后通过 arXiv 查询指定的历史版本。")
        subjects = [s["subject"] for s in item.get("subjects", []) if s.get("subjectScheme") == "arXiv"]
        categories = [s.rsplit("(", 1)[-1].rstrip(")") for s in subjects]
        abstract = next((v["description"] for v in item.get("descriptions", []) if v.get("descriptionType") == "Abstract"), "")
        authors = [" ".join(filter(None, (a.get("givenName"), a.get("familyName")))) or a.get("name") for a in item["creators"]]
        rows.append(paper(ident or key, item["titles"][0]["title"], authors, abstract, categories,
                          dates[0]["date"] if dates else str(item.get("publicationYear") or "")))
    return rows, min(10000, int(payload["meta"]["total"]))


def search(text="", cursor=None, field="all", category="", sort="relevance"):
    if not isinstance(text, str) or len(text) > 500 or not isinstance(field, str) or field not in FIELDS or sort not in ("latest", "relevance"):
        raise ValueError("论文搜索条件无效。")
    if not isinstance(category, str) or (category and not re.fullmatch(r"[a-z-]{2,15}(?:\.[A-Z]{2})?", category)):
        raise ValueError("论文分类无效。")
    if cursor is not None and (not isinstance(cursor, str) or not re.fullmatch(r"(atom|doi):[0-9]{1,5}", cursor)):
        raise ValueError("请重新搜索论文。")
    start = int(cursor.split(":")[1]) if cursor else 0
    ident = identifier(text)
    query = clean(text.replace('"', ' ').replace("\\", " "))
    if not ident and re.match(r"^(?:https?://|arxiv:|10\.48550/)", query, flags=re.I):
        raise ValueError("请输入有效的 arXiv 编号或论文链接。")
    latest = sort == "latest" or not query

    def load():
        use_doi = cursor.startswith("doi:") if cursor else not (query or category)
        if not use_doi:
            terms = [FIELDS[field] + ':"' + query + '"'] if query else []
            if category:
                terms.append("cat:" + category)
            params = {"id_list": ident} if ident else {
                "search_query": " AND ".join(terms), "start": start, "max_results": PAGE,
                "sortBy": "submittedDate" if latest else "relevance", "sortOrder": "descending"}
            try:
                rows, total = atom(params)
            except (requests.RequestException, ET.ParseError, ValueError):
                if cursor:
                    raise ValueError("arXiv 暂时无法加载下一页，请稍后重试。") from None
                use_doi = True
        if use_doi:
            try:
                rows, total = datacite(query, field, category, latest, start, ident)
            except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError):
                raise ValueError("论文检索暂不可用，请稍后重试。") from None
        if ident:
            # An unversioned lookup can return the latest revision, never a different work.
            rows = [row for row in rows if row["ref"].lower() == PREFIX + ident.lower()
                    or re.sub(r"v\d+$", "", row["ref"].lower()) == PREFIX + ident.lower()]
        provider = "doi" if use_doi else "atom"
        more = not ident and rows and start + PAGE < total
        return {"rows": rows, "next_cursor": f"{provider}:{start + PAGE}" if more else None,
                "index": "DataCite" if use_doi else "arXiv"}

    return cached((query, field, category, latest, cursor), load)


def details(ref):
    ident = paper_id(ref)
    rows = cached(ref, lambda: search(ident))["rows"]
    if not rows:
        raise ValueError("未找到这篇论文。")
    return rows[0]


def acquire(ref, destination, checkpoint):
    ident = paper_id(ref)
    metadata = details(ref)
    destination.mkdir(parents=True, exist_ok=False)
    path = destination / "paper.pdf"
    try:
        with requests.get("https://arxiv.org/pdf/" + ident, headers=HEADERS, stream=True,
                          allow_redirects=False, timeout=(10, 60)) as response:
            if response.status_code != 200:
                raise ValueError("arXiv 暂未提供这篇论文的 PDF，请稍后重试。")
            size = 0
            with path.open("wb") as output:
                for chunk in response.iter_content(128 * 1024):
                    size += len(chunk)
                    if size > LIMIT:
                        raise ValueError("论文超过 200 MB。")
                    output.write(chunk)
        with path.open("rb") as stream:
            if not stream.read(1024).lstrip().startswith(b"%PDF-"):
                raise ValueError("arXiv 返回的文件不是有效的 PDF。")
    except requests.RequestException:
        raise ValueError("arXiv 论文下载中断，请重试。") from None
    if checkpoint is not None:
        checkpoint["paper"] = metadata
    return path
