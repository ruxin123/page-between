import { formatPages } from "./mineru.mjs";

export function downloadFile(result) {
  if (window.webkit?.messageHandlers?.appNative) {
    window.webkit.messageHandlers.appNative.postMessage({
      action: "saveExport",
      path: result.download,
      name: result.name,
    });
  } else {
    const link = document.createElement("a");
    link.href = result.download;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
  }
}

export function createBookExport({ post, getBook }) {
  const $ = (id) => document.getElementById(id);
  let book;
  function open(id) {
    if ($("export-submit").disabled) {
      $("export-dialog").showModal();
      return;
    }
    book = getBook(id);
    if (!book) return;
    const pdf = book.type === "pdf";
    $("export-book-title").textContent = book.title;
    $("export-pages-row").hidden = !pdf;
    $("export-pages").required = pdf;
    $("export-pages").value = pdf ? `1-${book.pages}` : "";
    $("export-known").hidden = !book.enhancedPages?.length;
    $("export-policy").textContent = pdf
      ? "TXT 跳过无文字页，EPUB 将未解析页保留为图片。"
      : book.sourcePending ? "仅导出当前可读的章节。" : "";
    $("export-status").textContent = "";
    $("export-dialog").showModal();
  }
  $("export-all").onclick = () => {
    if (book) $("export-pages").value = `1-${book.pages}`;
  };
  $("export-known").onclick = () => {
    $("export-pages").value = formatPages(book.enhancedPages);
  };
  $("export-form").onsubmit = async (event) => {
    event.preventDefault();
    if (!book || $("export-submit").disabled) return;
    const format = event.submitter?.value || "epub";
    $("export-submit").disabled = $("export-txt").disabled = true;
    $("export-status").textContent = format === "txt" ? "正在提取正文…" : "正在准备 EPUB…";
    try {
      const result = await post(`/api/export/${format}`, {
        book: book.id,
        pages: $("export-pages").value,
      });
      downloadFile(result);
      $("export-status").textContent = result.skippedPages
        ? `已跳过 ${result.skippedPages} 个无文字页。`
        : result.fallbackPages?.length
          ? `${result.fallbackPages.length} 页保留原图。`
          : result.fallbackObjects
            ? `${result.fallbackObjects} 个复杂区块保留原图。`
            : "";
    } catch (error) {
      $("export-status").textContent = error.message;
    } finally {
      $("export-submit").disabled = $("export-txt").disabled = false;
    }
  };
  return { open };
}
