"""Local format adapters. EPUB content is retained, not flattened into TXT."""

import hashlib
import json
import mimetypes
import re
import shutil
import subprocess
import tempfile
import zipfile
import os
import math
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from urllib.parse import quote, unquote, urlsplit

from lxml import etree
from pypdf import PdfReader

from paths import ROOT, BOOK_ROOT, DATA_PREFIX
from storage import save

XML = etree.XMLParser(resolve_entities=False, no_network=True)
OPF = {"o": "http://www.idpf.org/2007/opf", "dc": "http://purl.org/dc/elements/1.1/"}
NCX = {"n": "http://www.daisy.org/z3986/2005/ncx/"}
CONVERT = {
    ".md": "markdown",
    ".markdown": "markdown",
    ".html": "html",
    ".htm": "html",
    ".fb2": "fb2",
    ".docx": "docx",
    ".odt": "odt",
    ".rtf": "rtf",
}
SUPPORTED = {".pdf", ".epub", ".txt", ".cbz", ".mobi", ".azw", ".azw3", *CONVERT}


def defaults(extension):
    return extension.lower() in {".pdf", ".txt"}


def convert_document(source, target, *, title=None):
    pandoc = shutil.which("pandoc")
    if not pandoc:
        raise ValueError("转换组件不可用，请安装完整 App。")
    with tempfile.TemporaryDirectory(prefix=".convert-", dir=target.parent) as staging:
        output, log = Path(staging) / "book.epub", Path(staging) / "messages.json"
        try:
            subprocess.run(
                [
                    pandoc,
                    str(source),
                    "--sandbox",
                    "--from=" + CONVERT[source.suffix.lower()],
                    "--to=epub3",
                    "--lua-filter=" + str(ROOT / "normalize-headings.lua"),
                    "--metadata=reader-fallback-title:" + (title or source.stem),
                    "--resource-path=" + str(source.parent),
                    "--log=" + str(log),
                    "-o",
                    str(output),
                ],
                capture_output=True,
                text=True,
                check=True,
                timeout=90,
            )
        except subprocess.CalledProcessError as error:
            if "reader-embedded-image:" in (error.stderr or ""):
                raise ValueError(
                    "文件中的内嵌图片无法读取或过大，请检查图片后重试。"
                ) from None
            raise ValueError("文件转换失败，请检查文件是否完整。") from error
        messages = json.loads(log.read_text())
        if any(item.get("type") == "CouldNotFetchResource" for item in messages):
            raise ValueError(
                "文件引用的图片未包含在文件内，请先保存为内嵌图片的 HTML 或 EPUB 后导入。"
            )
        from epub_export import complete_package

        complete_package(output, converted=True)
        output.replace(target)


def safe_target(base, href, root):
    link = urlsplit(href)
    if link.scheme or link.netloc:
        raise ValueError("书籍资源必须位于本地书籍包中。")
    target = (base / unquote(link.path)).resolve()
    if not target.is_relative_to(root.resolve()):
        raise ValueError("书籍资源超出了文件包范围。")
    return target


def extract_zip(source, destination):
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if (
            len(entries) > 15000
            or sum(item.file_size for item in entries) > 600 * 1024 * 1024
        ):
            raise ValueError("文件包过大，请使用较小的书籍。")
        for item in entries:
            if item.filename.startswith("__MACOSX/") or PurePosixPath(
                item.filename
            ).name.startswith("._"):
                continue
            target = safe_target(destination, item.filename, destination)
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(item) as input_file, target.open("wb") as output:
                    shutil.copyfileobj(input_file, output)


def url_for(path):
    return (
        DATA_PREFIX
        + "/books/"
        + quote(path.resolve().relative_to(BOOK_ROOT.resolve()).as_posix())
    )


def path_for(url):
    path = urlsplit(url)
    prefix = DATA_PREFIX + "/books/"
    if path.scheme or path.netloc or not path.path.startswith(prefix):
        raise ValueError("书籍资源地址无效。")
    return safe_target(BOOK_ROOT, path.path[len(prefix) :], BOOK_ROOT)


def epub_metadata(content, *, published_content=None):
    content = content.resolve()

    def resource_url(path):
        return url_for(published_content / path.relative_to(content) if published_content is not None else path)

    container = etree.parse(str(content / "META-INF/container.xml"), XML)
    opf_path = safe_target(
        content,
        container.xpath('string(//*[local-name()="rootfile"]/@full-path)'),
        content,
    )
    package = etree.parse(str(opf_path), XML)
    manifest = {
        item.get("id"): item
        for item in package.xpath("//o:manifest/o:item", namespaces=OPF)
    }
    spine = package.xpath("//o:spine", namespaces=OPF)[0]
    chapters, indexes = [], {}
    for reference in spine:
        item = manifest.get(reference.get("idref"))
        if item is None or reference.get("linear") == "no":
            continue
        path = safe_target(opf_path.parent, item.get("href"), content)
        if not path.is_file():
            raise ValueError("EPUB 缺少正文文件。")
        try:
            document = etree.parse(str(path), XML)
        except etree.XMLSyntaxError as error:
            raise ValueError("EPUB 正文无法读取，可能损坏或受到保护。") from error
        title = document.xpath(
            'string(//*[local-name()="head"]/*[local-name()="title"])'
        ).strip()
        body = document.xpath('//*[local-name()="body"]')
        characters = sum(len("".join(element.itertext())) for element in body)
        indexes[path.resolve()] = len(chapters) + 1
        chapters.append(
            {
                "title": title or f"第 {len(chapters) + 1} 页",
                "url": resource_url(path),
                "characters": max(1, characters),
                "body": "",
            }
        )
    if not chapters:
        raise ValueError("EPUB 没有可阅读的正文。")

    def destination(base, href):
        if urlsplit(href).scheme or urlsplit(href).netloc:
            return None, ""
        target = safe_target(base, href, content)
        return indexes.get(target), unquote(urlsplit(href).fragment)

    def ncx_items(parent, base):
        result = []
        for node in parent.findall("n:navPoint", NCX):
            title = node.findtext(
                "n:navLabel/n:text", default="", namespaces=NCX
            ).strip()
            target = node.find("n:content", NCX)
            index, fragment = (
                destination(base, target.get("src"))
                if target is not None
                else (None, "")
            )
            result.append(
                {
                    "title": title,
                    "index": index,
                    "fragment": fragment,
                    "children": ncx_items(node, base),
                }
            )
        return result

    def nav_items(ordered_list, base):
        result = []
        for node in ordered_list:
            if not isinstance(node.tag, str) or etree.QName(node).localname != "li":
                continue
            label = next(
                (
                    child
                    for child in node
                    if isinstance(child.tag, str)
                    and etree.QName(child).localname in {"a", "span"}
                ),
                None,
            )
            if label is None:
                continue
            title = "".join(label.itertext()).strip()
            index, fragment = (
                destination(base, label.get("href"))
                if label.get("href")
                else (None, "")
            )
            nested = next(
                (
                    child
                    for child in node
                    if isinstance(child.tag, str)
                    and etree.QName(child).localname == "ol"
                ),
                None,
            )
            result.append(
                {
                    "title": title,
                    "index": index,
                    "fragment": fragment,
                    "children": nav_items(nested, base) if nested is not None else [],
                }
            )
        return result

    nav = next(
        (
            item
            for item in manifest.values()
            if "nav" in item.get("properties", "").split()
        ),
        None,
    )
    toc, toc_source = [], "spine"
    if nav is not None:
        path = safe_target(opf_path.parent, nav.get("href"), content)
        document = etree.parse(str(path), XML)
        ordered = document.xpath(
            '//*[local-name()="nav" and contains(@*[local-name()="type"],"toc")]/*[local-name()="ol"]'
        )
        if ordered:
            toc = nav_items(ordered[0], path.parent)
            toc_source = "epub-nav"
    if not toc and spine.get("toc") in manifest:
        path = safe_target(
            opf_path.parent, manifest[spine.get("toc")].get("href"), content
        )
        document = etree.parse(str(path), XML)
        nav_map = document.find("n:navMap", NCX)
        if nav_map is not None:
            toc = ncx_items(nav_map, path.parent)
            toc_source = "epub-ncx"
    if not toc:
        toc = [
            {
                "title": chapter["title"],
                "index": index + 1,
                "fragment": "",
                "children": [],
            }
            for index, chapter in enumerate(chapters)
        ]
    for item in flatten_toc(toc):
        if item["index"] and item["title"]:
            chapter = chapters[item["index"] - 1]
            if not chapter.get("named") or (
                not item.get("fragment") and not item.get("children")
            ):
                chapter["title"], chapter["named"] = item["title"], True
    cover_id = package.xpath('string(//o:meta[@name="cover"]/@content)', namespaces=OPF)
    cover = manifest.get(cover_id)
    if cover is None:
        cover = next(
            (
                item
                for item in manifest.values()
                if "cover-image" in item.get("properties", "").split()
            ),
            None,
        )
    cover_url = (
        resource_url(safe_target(opf_path.parent, cover.get("href"), content))
        if cover is not None
        else None
    )
    metadata = {
        "type": "epub",
        "title": package.xpath("string(//dc:title)", namespaces=OPF).strip(),
        "author": "、".join(package.xpath("//dc:creator/text()", namespaces=OPF)),
        "language": package.xpath("string(//dc:language)", namespaces=OPF) or "zh",
        "layout": package.xpath(
            'string(//o:meta[@property="rendition:layout"])', namespaces=OPF
        )
        or "reflowable",
        "cover": cover_url,
        "chapters": chapters,
        "toc": toc,
        "tocSource": toc_source,
    }
    if opf_path.relative_to(content).as_posix() == "EPUB/book.opf":
        from fanqie_source import package_source

        identity, _ = package_source(package.getroot())
        metadata.update(identity)
    marker = content / "META-INF/page-between.json"
    if marker.is_file() and marker.stat().st_size <= 100000:
        try:
            source = json.loads(marker.read_text())
            pages = source.get("pages", [])
            if (
                source.get("schema") == 1
                and re.fullmatch(r"[0-9a-f]{64}", source.get("sourceHash", ""))
                and isinstance(pages, list)
                and pages
                and all(type(page) is int and 1 <= page <= 100000 for page in pages)
            ):
                metadata.update(
                    sourcePdfHash=source["sourceHash"], sourcePdfPages=pages
                )
                for chapter in chapters:
                    root = etree.parse(str(path_for(chapter["url"])), XML)
                    markers = root.xpath('//*[starts-with(@id,"pdf-page-")]/@id')
                    if markers and re.fullmatch(r"pdf-page-\d+", markers[0]):
                        page = int(markers[0].removeprefix("pdf-page-"))
                        if page in pages:
                            chapter["sourcePdfPage"] = page
        except (ValueError, TypeError, AttributeError):
            pass
    return metadata


def flatten_toc(items):
    for item in items:
        yield item
        yield from flatten_toc(item.get("children", []))


def position_label(book, position):
    index = position["index"]
    if book["type"] == "pdf":
        end = position.get("endIndex")
        if type(end) is int and index < end <= book.get("pages", 0):
            return f"PDF 第 {index}–{end} 页"
        return f"PDF 第 {index} 页"
    if book["type"] == "epub":
        if position.get("resource"):
            return "原书附加内容"
        matches = [
            item
            for item in flatten_toc(book.get("toc", []))
            if item.get("index") == index
            and item.get("fragment", "") == position.get("fragment", "")
            and item.get("title")
        ]
        if matches:
            leaves = [item for item in matches if not item.get("children")]
            return (leaves or matches)[-1]["title"]
    return book["chapters"][index - 1]["title"]


def decode_text(data):
    for encoding in (
        ["utf-16"]
        if data.startswith((b"\xff\xfe", b"\xfe\xff"))
        else ["utf-8-sig", "gb18030"]
    ):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    raise ValueError("文字编码无法识别，请保存为 UTF-8 后重试。")


def load_html(source):
    data = source.read_bytes()
    declared = re.search(br"<meta\b[^>]*charset\s*=|<\?xml\b[^>]*encoding\s*=", data[:8192], re.I)
    if declared:
        parser = etree.HTMLParser(no_network=True)
    else:
        data = decode_text(data).encode("utf-8")
        parser = etree.HTMLParser(encoding="utf-8", no_network=True)
    document = etree.ElementTree(etree.fromstring(data, parser))
    for meta in document.xpath("//meta[@charset]"):
        meta.set("charset", "utf-8")
    for meta in document.xpath('//meta[translate(@http-equiv,"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="content-type"]'):
        meta.set("content", "text/html; charset=utf-8")
    return document


def html_metadata(source):
    document = load_html(source)
    title = document.xpath("string(//title)").strip() or source.stem
    toc = []
    for index, element in enumerate(document.xpath("//h1|//h2|//h3")):
        anchor = element.get("id") or f"reader-heading-{index}"
        element.set("id", anchor)
        toc.append(
            {
                "title": "".join(element.itertext()).strip(),
                "index": 1,
                "fragment": anchor,
                "children": [],
            }
        )
    source.write_bytes(etree.tostring(document, method="html", encoding="utf-8"))
    body = document.xpath("//body")
    length = len("".join(body[0].itertext())) if body else 1
    return {
        "type": "epub",
        "title": title,
        "author": "本地导入",
        "language": document.xpath("string(//html/@lang)") or ("zh" if re.search(r"[\u4e00-\u9fff]", "".join(document.getroot().itertext())) else "en"),
        "layout": "reflowable",
        "chapters": [
            {
                "title": title,
                "url": url_for(source),
                "characters": max(1, length),
                "body": "",
            }
        ],
        "toc": toc or [{"title": title, "index": 1, "fragment": "", "children": []}],
        "tocSource": "html-headings",
    }


def normalize_kindle_package(content, legacy_html=False):
    """Turn KindleUnpack's package into EPUB 3, keeping its original navigation."""
    container_path = content / "META-INF/container.xml"
    if container_path.is_file():
        container = etree.parse(str(container_path), XML)
        opf_path = safe_target(
            content,
            container.xpath('string(//*[local-name()="rootfile"]/@full-path)'),
            content,
        )
    else:
        packages = [
            path
            for path in content.glob("*.opf")
            if path.is_file() and not path.name.startswith("._")
        ]
        if not packages:
            return False
        if len(packages) != 1:
            raise ValueError("Kindle 包含多个出版文件，无法确定阅读顺序。")
        opf_path = packages[0]
    package = etree.parse(str(opf_path), XML)
    root = package.getroot()
    metadata = root.find("o:metadata", OPF)
    manifest = root.find("o:manifest", OPF)
    spine = root.find("o:spine", OPF)
    if metadata is None or manifest is None or spine is None:
        raise ValueError("Kindle 缺少出版信息或阅读顺序。")
    title = metadata.findtext("dc:title", default="电子书", namespaces=OPF)
    language = metadata.findtext("dc:language", default="und", namespaces=OPF)
    if legacy_html:
        pandoc = shutil.which("pandoc")
        if not pandoc:
            raise ValueError("Kindle 转换组件不可用，请安装完整 App。")
        items = {item.get("id"): item for item in manifest}
        for reference in spine:
            item = items.get(reference.get("idref"))
            if item is None:
                raise ValueError("Kindle 缺少正文资源。")
            source = safe_target(opf_path.parent, item.get("href"), content)
            temporary = source.with_name("." + source.name + ".xhtml.tmp")
            try:
                subprocess.run(
                    [
                        pandoc,
                        str(source),
                        "--sandbox",
                        "--from=html",
                        "--to=html5",
                        "--standalone",
                        "--mathml",
                        "--wrap=none",
                        "--metadata=title=",
                        "--metadata=pagetitle=" + title,
                        "--metadata=lang=" + language,
                        "--output",
                        str(temporary),
                    ],
                    check=True,
                    capture_output=True,
                    timeout=180,
                )
                document = etree.parse(str(temporary), XML)
                for block in document.xpath(
                    '//*[local-name()="div"][@height or @width]'
                ):
                    style = block.get("style", "").rstrip("; ")
                    for dimension in ("height", "width"):
                        value = block.attrib.pop(dimension, None)
                        if value and re.fullmatch(
                            r"\d+(?:\.\d+)?(?:%|em|rem|px|pt|cm|mm|in)?", value
                        ):
                            if value[-1].isdigit():
                                value += "px"
                            style += f";{dimension}:{value}"
                    if style:
                        block.set("style", style.lstrip(";"))
                document.write(str(temporary), xml_declaration=True, encoding="utf-8")
                temporary.replace(source)
                item.set("media-type", "application/xhtml+xml")
            finally:
                temporary.unlink(missing_ok=True)
    root.set("version", "3.0")
    for tours in root.findall("o:tours", OPF):
        # KindleUnpack emits this obsolete OEB element even when it is empty.
        root.remove(tours)
    for element in list(metadata):
        # OPF 2's creator/identifier attributes are not EPUB 3 metadata attributes.
        for attribute in list(element.attrib):
            if attribute.startswith("{" + OPF["o"] + "}"):
                del element.attrib[attribute]
        if (
            element.tag == "{" + OPF["o"] + "}meta"
            and element.get("property") == "dcterms:modified"
        ):
            metadata.remove(element)
    etree.SubElement(
        metadata, "{" + OPF["o"] + "}meta", property="dcterms:modified"
    ).text = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    cover = metadata.find('o:meta[@name="cover"]', OPF)
    if cover is not None:
        item = next(
            (item for item in manifest if item.get("id") == cover.get("content")), None
        )
        if item is not None:
            item.set(
                "properties",
                " ".join(
                    sorted(set(item.get("properties", "").split()) | {"cover-image"})
                ),
            )
        metadata.remove(cover)
    nav_item = next(
        (item for item in manifest if "nav" in item.get("properties", "").split()), None
    )
    if nav_item is None:
        xhtml = "http://www.w3.org/1999/xhtml"
        epub = "http://www.idpf.org/2007/ops"
        document = etree.Element(
            "{" + xhtml + "}html", nsmap={None: xhtml, "epub": epub}
        )
        document.set("lang", language)
        head = etree.SubElement(document, "{" + xhtml + "}head")
        etree.SubElement(head, "{" + xhtml + "}title").text = (
            "目录" if language.startswith("zh") else "Contents"
        )
        body = etree.SubElement(document, "{" + xhtml + "}body")
        nav = etree.SubElement(
            body, "{" + xhtml + "}nav", {"{" + epub + "}type": "toc", "id": "toc"}
        )
        listing = etree.SubElement(nav, "{" + xhtml + "}ol")
        ncx_item = next(
            (item for item in manifest if item.get("id") == spine.get("toc")), None
        )
        if ncx_item is None:
            ncx_item = next(
                (
                    item
                    for item in manifest
                    if item.get("media-type") == "application/x-dtbncx+xml"
                ),
                None,
            )

        def href(base, value):
            link = urlsplit(value)
            target = safe_target(base, value, content)
            relative = Path(os.path.relpath(target, opf_path.parent)).as_posix()
            return quote(relative, safe="/") + (
                "#" + quote(unquote(link.fragment), safe="") if link.fragment else ""
            )

        def navigation(parent, output, base):
            for point in parent.findall("n:navPoint", NCX):
                row = etree.SubElement(output, "{" + xhtml + "}li")
                label = point.findtext(
                    "n:navLabel/n:text", default="章节", namespaces=NCX
                )
                destination = point.find("n:content", NCX)
                if destination is not None:
                    etree.SubElement(
                        row,
                        "{" + xhtml + "}a",
                        href=href(base, destination.get("src", "")),
                    ).text = label
                else:
                    etree.SubElement(row, "{" + xhtml + "}span").text = label
                if point.findall("n:navPoint", NCX):
                    navigation(point, etree.SubElement(row, "{" + xhtml + "}ol"), base)

        if ncx_item is not None:
            ncx_path = safe_target(opf_path.parent, ncx_item.get("href"), content)
            ncx = etree.parse(str(ncx_path), XML).find("n:navMap", NCX)
            if ncx is not None:
                navigation(ncx, listing, ncx_path.parent)
        if not len(listing):
            items = {item.get("id"): item for item in manifest}
            for index, reference in enumerate(spine, 1):
                item = items.get(reference.get("idref"))
                if item is None:
                    continue
                row = etree.SubElement(listing, "{" + xhtml + "}li")
                etree.SubElement(
                    row,
                    "{" + xhtml + "}a",
                    href=href(opf_path.parent, item.get("href", "")),
                ).text = f"第 {index} 节"
        name, serial = "reader-nav.xhtml", 0
        ids = {item.get("id") for item in manifest}
        while (opf_path.parent / name).exists() or Path(name).stem in ids:
            serial += 1
            name = f"reader-nav-{serial}.xhtml"
        (opf_path.parent / name).write_bytes(
            etree.tostring(document, xml_declaration=True, encoding="utf-8")
        )
        etree.SubElement(
            manifest,
            "{" + OPF["o"] + "}item",
            id=Path(name).stem,
            href=name,
            **{"media-type": "application/xhtml+xml", "properties": "nav"},
        )
    documents = {}
    for item in manifest:
        if item.get("media-type") == "application/xhtml+xml":
            path = safe_target(opf_path.parent, item.get("href"), content)
            document = etree.parse(str(path), XML)
            documents[path] = document
            properties = set(item.get("properties", "").split())
            if document.xpath(
                '//*[namespace-uri()="http://www.w3.org/1998/Math/MathML"]'
            ):
                properties.add("mathml")
            if document.xpath('//*[namespace-uri()="http://www.w3.org/2000/svg"]'):
                properties.add("svg")
            if properties:
                item.set("properties", " ".join(sorted(properties)))
    for reference in root.findall("o:guide/o:reference", OPF):
        link = urlsplit(reference.get("href", ""))
        path = safe_target(opf_path.parent, reference.get("href", ""), content)
        document = documents.get(path)
        if (
            link.fragment
            and document is not None
            and not document.xpath(
                "//*[@id=$value or @name=$value]", value=unquote(link.fragment)
            )
        ):
            # Some legacy start-reading pointers have no corresponding HTML anchor.
            reference.set("href", link._replace(fragment="").geturl())
    package.write(str(opf_path), xml_declaration=True, encoding="utf-8")
    if not container_path.exists():
        container_path.parent.mkdir(parents=True, exist_ok=True)
        namespace = "urn:oasis:names:tc:opendocument:xmlns:container"
        container = etree.Element(
            "{" + namespace + "}container", version="1.0", nsmap={None: namespace}
        )
        files = etree.SubElement(container, "{" + namespace + "}rootfiles")
        etree.SubElement(
            files,
            "{" + namespace + "}rootfile",
            **{
                "full-path": opf_path.relative_to(content).as_posix(),
                "media-type": "application/oebps-package+xml",
            },
        )
        container_path.write_bytes(
            etree.tostring(container, xml_declaration=True, encoding="utf-8")
        )
    return True


def text_toc(chapters):
    toc = []
    for index, chapter in enumerate(chapters):
        item = {
            "title": chapter["title"],
            "index": index + 1,
            "fragment": "",
            "children": [],
        }
        if chapter.get("volume"):
            if not toc or toc[-1]["title"] != chapter["volume"]:
                toc.append(
                    {
                        "title": chapter["volume"],
                        "index": index + 1,
                        "fragment": "",
                        "children": [],
                    }
                )
            toc[-1]["children"].append(item)
        else:
            toc.append(item)
    return toc


def text_chapter_index(book, offset):
    if type(offset) is not int or not 0 <= offset <= 1000000000:
        raise ValueError("原文字符位置无效。")
    return max(
        [
            index
            for index, chapter in enumerate(book.get("chapters", []), 1)
            if chapter.get("sourceOffset", 0) <= offset
        ]
        or [1]
    )


def text_metadata(source, destination, enabled):
    text = decode_text(source.read_bytes())
    if not text.strip():
        raise ValueError("文件中没有可阅读的文字。")
    node = shutil.which("node")
    if not node:
        raise ValueError("需要 Node.js 才能建立 TXT 章节索引。")
    parsed = subprocess.run(
        [node, str(ROOT / "parse_text.mjs")],
        input=json.dumps({"text": text, "enabled": enabled}),
        text=True,
        capture_output=True,
        check=True,
        timeout=40,
    )
    chapters = json.loads(parsed.stdout)
    output = destination / "text.json"
    save(output, chapters)
    return {
        "type": "txt",
        "title": source.stem,
        "author": "本地导入",
        "language": "zh" if re.search(r"[\u4e00-\u9fff]", text) else "en",
        "toc": text_toc(chapters),
        "chapters": [{**chapter, "body": ""} for chapter in chapters],
        "contentUrl": url_for(output),
        "tocSource": "txt-rules" if enabled else "text",
    }


def pdf_destination_y(page, destination):
    def number(value):
        try:
            value = float(value)
            return value if math.isfinite(value) else None
        except (TypeError, ValueError):
            return None

    media, crop = page.mediabox, page.cropbox
    x0, y0 = max(media.left, crop.left), max(media.bottom, crop.bottom)
    x1, y1 = min(media.right, crop.right), min(media.top, crop.top)
    if x1 <= x0 or y1 <= y0:
        x0, y0, x1, y1 = media
    rotation = page.rotation % 360
    value = number(destination.left if rotation in (90, 270) else destination.top)
    if value is None:
        return 0.0
    if rotation == 90:
        ratio = (value - float(x0)) / float(x1 - x0)
    elif rotation == 180:
        ratio = (value - float(y0)) / float(y1 - y0)
    elif rotation == 270:
        ratio = (float(x1) - value) / float(x1 - x0)
    else:
        ratio = (float(y1) - value) / float(y1 - y0)
    return max(0.0, min(1.0, ratio))


def pdf_metadata(source):
    from pdf_enhancement import tree_from_entries

    reader = PdfReader(source)
    if reader.is_encrypted and not reader.decrypt(""):
        raise ValueError("PDF 需要密码，请先导入可直接打开的副本。")
    toc = []

    def walk(items, level=0):
        for item in items:
            if isinstance(item, list):
                walk(item, level + 1)
            else:
                number = reader.get_destination_page_number(item)
                if number is not None and number >= 0:
                    toc.append(
                        {
                            "title": item.title,
                            "index": number + 1,
                            "printed": "",
                            "level": level,
                            "pdfY": pdf_destination_y(reader.pages[number], item),
                        }
                    )

    walk(reader.outline)
    if (
        toc
        and sum(
            bool(re.match(r"^(?:扫描书|Page\s*\d|[0-9A-F]{8,})", item["title"], re.I))
            for item in toc
        )
        > len(toc) * 0.7
    ):
        toc = []
    return {
        "type": "pdf",
        "title": source.stem,
        "author": reader.metadata.author or "本地导入",
        "pages": len(reader.pages),
        "url": url_for(source),
        "toc": tree_from_entries(toc),
        "tocSource": "pdf-outline" if toc else "pending",
        "pdfOutlineVersion": 1,
        "pageOffset": None,
        "language": "zh" if re.search(r"[\u4e00-\u9fff]", source.stem) else "en",
    }


def import_book(source, *, enabled=None, ident=None, title=None, shelf=None):
    extension = source.suffix.lower()
    if extension not in SUPPORTED:
        raise ValueError("暂不支持这个文件格式。")
    enabled = defaults(extension) if enabled is None else enabled
    digest = hashlib.sha256()
    if source.is_dir():
        for file in sorted(source.rglob("*")):
            if (
                file.is_file()
                and not file.name.startswith("._")
                and file.suffix != ".plist"
            ):
                digest.update(file.relative_to(source).as_posix().encode())
                digest.update(file.read_bytes())
    else:
        with source.open("rb") as file:
            for chunk in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(chunk)
    ident = ident or digest.hexdigest()[:24]
    destination = BOOK_ROOT / ident
    destination.mkdir(parents=True, exist_ok=True)
    original = destination / ("original" + extension)
    if source.is_file() and source.resolve() != original.resolve():
        shutil.copy2(source, original)
    if extension == ".pdf":
        metadata = pdf_metadata(original)
    elif extension == ".txt":
        metadata = text_metadata(original, destination, enabled)
    else:
        content = destination / "content"
        content.mkdir(exist_ok=True)
        if extension in {".mobi", ".azw", ".azw3"}:
            import mobi
            import contextlib, io

            temporary = None
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    temporary, extracted = mobi.extract(str(original))
                extracted = Path(extracted)
                if extracted.suffix == ".epub":
                    extract_zip(extracted, content)
                    normalize_kindle_package(content)
                    metadata = epub_metadata(content)
                elif extracted.suffix == ".html":
                    shutil.copytree(extracted.parent, content, dirs_exist_ok=True)
                    metadata = (
                        epub_metadata(content)
                        if normalize_kindle_package(content, legacy_html=True)
                        else html_metadata(content / extracted.name)
                    )
                elif extracted.suffix == ".pdf":
                    target = destination / "render.pdf"
                    shutil.copy2(extracted, target)
                    metadata = pdf_metadata(target)
                else:
                    raise ValueError("此 Kindle 文件没有可阅读的正文。")
            except Exception as error:
                raise ValueError(
                    "Kindle 文件无法导入，请使用完整、可直接读取的版本。"
                ) from error
            finally:
                if temporary:
                    shutil.rmtree(temporary, ignore_errors=True)
        elif extension == ".epub":
            if source.is_dir():
                # Only package assets are copied; Apple account metadata is excluded.
                container = etree.parse(str(source / "META-INF/container.xml"), XML)
                package_path = safe_target(
                    source,
                    container.xpath('string(//*[local-name()="rootfile"]/@full-path)'),
                    source,
                )
                package = etree.parse(str(package_path), XML)
                resources = [source / "META-INF/container.xml", package_path]
                resources += [
                    safe_target(package_path.parent, item.get("href"), source)
                    for item in package.xpath("//o:manifest/o:item", namespaces=OPF)
                ]
                for resource in resources:
                    target = content / resource.relative_to(source)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    if resource.is_file():
                        shutil.copy2(resource, target)
                with zipfile.ZipFile(original, "w", zipfile.ZIP_DEFLATED) as archive:
                    archive.writestr("mimetype", "application/epub+zip")
                    for file in resources:
                        if file.is_file():
                            archive.write(file, file.relative_to(source).as_posix())
            else:
                extract_zip(original, content)
        elif extension == ".cbz":
            extract_zip(original, content)
            images = sorted(
                (
                    file
                    for file in content.rglob("*")
                    if not file.name.startswith("._")
                    and file.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
                ),
                key=lambda p: [
                    int(s) if s.isdigit() else s
                    for s in re.split(r"(\d+)", p.as_posix())
                ],
            )
            if not images:
                raise ValueError("漫画文件包中没有图片。")
            chapters = []
            for index, image in enumerate(images):
                html = content / f"page-{index + 1}.html"
                html.write_text(
                    '<!doctype html><html><head><meta charset="utf-8"></head><body><img style="width:100%;height:auto" src="'
                    + url_for(image)
                    + '"></body></html>',
                    encoding="utf-8",
                )
                chapters.append(
                    {
                        "title": f"第 {index + 1} 页",
                        "url": url_for(html),
                        "body": "",
                        "characters": 1,
                    }
                )
            metadata = {
                "type": "epub",
                "layout": "comic",
                "title": source.stem,
                "author": "本地导入",
                "language": "zh",
                "cover": url_for(images[0]),
                "chapters": chapters,
                "toc": [
                    {
                        "title": c["title"],
                        "index": i + 1,
                        "fragment": "",
                        "children": [],
                    }
                    for i, c in enumerate(chapters)
                ],
                "tocSource": "image-order",
            }
        else:
            converted = destination / "converted.epub"
            convert_document(original, converted, title=source.stem)
            extract_zip(converted, content)
        if extension not in {".cbz", ".mobi", ".azw", ".azw3"}:
            metadata = epub_metadata(content)
    native_title = metadata.get("title")
    metadata.update(
        {
            "id": ident,
            "title": title
            or (
                native_title
                if native_title not in {"", "original", "converted", None}
                else source.stem
            ),
            "format": extension[1:].upper(),
            "parseEnabled": enabled,
            "shelf": shelf or ("学习" if extension == ".pdf" else "小说"),
            "onShelf": extension == ".pdf",
            "originalUrl": url_for(original),
            "sourceHash": digest.hexdigest(),
            "processing": "pending"
            if extension == ".pdf" and enabled and not metadata["toc"]
            else "ready",
        }
    )
    if extension == ".pdf":
        metadata["language"] = (
            "zh" if re.search(r"[\u4e00-\u9fff]", metadata["title"]) else "en"
        )
    save(destination / "book.json", metadata)
    return metadata
