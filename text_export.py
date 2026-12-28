"""UTF-8 export from the book files, independent of reader state and enrichment."""

import re
import uuid

from lxml import etree
from pypdf import PdfReader

from book_import import XML, decode_text, load_html, path_for
from cache_policy import prune_exports
from epub_export import filename
from paths import CACHE

BLOCKS = set(
    "address article aside blockquote caption dd div dl dt figcaption figure footer "
    "h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tr ul".split()
)
SKIP = set(
    "head script style template noscript nav img svg audio video iframe object "
    "rp rt annotation annotation-xml".split()
)
EPUB_TYPE = "{http://www.idpf.org/2007/ops}type"


def chapter_text(source):
    try:
        root = etree.parse(str(source), XML)
    except etree.XMLSyntaxError:
        # Older Kindle imports may contain HTML rather than XHTML.
        root = load_html(source)
    body = root.find(".//{*}body")
    if body is None:
        return ""

    lines, parts = [], []

    def flush(force=False):
        line = re.sub(r"[ \t\r\n\f]+", " ", "".join(parts)).strip(" ")
        parts.clear()
        if line or force:
            lines.append(line)

    def visit(node, pre=False):
        if not isinstance(node.tag, str):
            return
        tag = etree.QName(node).localname.lower()
        if (
            tag in SKIP or "hidden" in node.attrib
            or node.get("aria-hidden") == "true"
            or node.get("role") in {"doc-toc", "doc-pagebreak", "doc-backlink"}
            or {"toc", "titlepage", "pagebreak"} & set(node.get(EPUB_TYPE, "").split())
            or re.search(r"(?:display\s*:\s*none|visibility\s*:\s*hidden)\b", node.get("style", ""), re.I)
        ):
            return
        if tag == "br":
            if pre:
                parts.append("\n")
            else:
                flush(force=True)
            return
        block = tag in BLOCKS or (tag == "math" and node.get("display") == "block")
        if block:
            flush()
        if tag == "math" and node.get("alttext"):
            parts.append(node.get("alttext"))
        else:
            if tag in {"td", "th"} and parts:
                parts.append(" ")
            parts.append(node.text or "")
            for child in node:
                visit(child, pre or tag == "pre")
                parts.append(child.tail or "")
        if tag == "pre":
            lines.append("".join(parts).strip("\n"))
            parts.clear()
        elif block:
            flush()

    visit(body)
    flush()
    return "\n".join(lines).strip("\n")


def build(book, pages=None):
    prune_exports(CACHE)
    directory = CACHE / "exports"
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / (uuid.uuid4().hex + ".txt")
    skipped = 0
    try:
        with output.open("w", encoding="utf-8", newline="") as stream:
            def write_section(text):
                if stream.tell():
                    stream.write("\n\n")
                stream.write(text)

            if book["type"] == "txt":
                text = decode_text(path_for(book["originalUrl"]).read_bytes())
                if text.strip():
                    stream.write(text)
            elif book["type"] == "pdf":
                with path_for(book["url"]).open("rb") as source:
                    reader = PdfReader(source)
                    for number in pages or range(1, book["pages"] + 1):
                        text = reader.pages[number - 1].extract_text().strip("\r\n")
                        if not text.strip():
                            skipped += 1
                            continue
                        write_section(text)
            else:
                for chapter in book["chapters"]:
                    text = chapter_text(path_for(chapter["url"]))
                    if text.strip():
                        write_section(text)
            if not stream.tell():
                raise ValueError("没有可导出的文字。")
    except Exception:
        output.unlink(missing_ok=True)
        raise
    return {"id": output.name, "name": filename(book["title"], ".txt"), "skippedPages": skipped}
