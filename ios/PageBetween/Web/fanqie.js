(() => {
  const bridge = window.webkit?.messageHandlers?.pageBetweenComments;
  const heading = document.querySelector("h1[data-fq]");
  const item = heading?.getAttribute("data-fq") || location.pathname.match(/\/c(\d{15,24})\.xhtml$/)?.[1];
  if (!bridge || !item || document.documentElement.dataset.fqMounted) return;
  document.documentElement.dataset.fqMounted = "1";
  const paragraphs = [...document.querySelectorAll("body p")];
  const mounted = new Set();
  function mark({index, paragraph, count, quote}, showCount) {
    const node = index === -1 ? (heading || document.querySelector("h1")) : paragraphs[paragraph];
    if (!node || mounted.has(index)) return;
    const text = node.textContent.replace(/\s/g, "");
    const fragment = quote.replace(/\s/g, "");
    if (index >= 0 && (!fragment || !text.includes(fragment))) return;
    mounted.add(index);
    const button = document.createElementNS("http://www.w3.org/1999/xhtml","button");
    button.setAttribute("type","button");
    button.setAttribute("data-fq-mark",showCount ? String(count) : "•••");
    button.setAttribute("aria-label",(index < 0 ? "章评" : "段评") + (showCount ? count + "条" : ""));
    button.style.cssText = "display:inline-block!important;min-width:2.2em!important;line-height:1.6!important;font-size:0.68em!important;font-weight:600;margin:0 0.18em!important;padding:0 0.36em!important;text-indent:0!important;border:0!important;border-radius:1em 1em 1em 0.15em!important;background:rgba(93,143,201,.22)!important;color:inherit!important;user-select:none;-webkit-user-select:none;vertical-align:middle";
    button.addEventListener("click",e=>{
      e.preventDefault(); e.stopPropagation();
      bridge.postMessage({item,index});
    },true);
    if (index >= 0 && text !== fragment && text.indexOf(fragment) === text.lastIndexOf(fragment)) {
      // Several mobile paragraphs can belong to the same EPUB paragraph.
      let remaining = text.indexOf(fragment) + fragment.length;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let part = walker.nextNode(); part; part = walker.nextNode()) {
        for (let i = 0; i < part.length; ++i) {
          if (!/\s/.test(part.data[i]) && --remaining === 0) {
            part.splitText(i + 1).before(button);
            return;
          }
        }
      }
    }
    node.appendChild(button);
  }
  const style = document.createElementNS("http://www.w3.org/1999/xhtml","style");
  style.textContent = "button[data-fq-mark]::after{content:attr(data-fq-mark);}";
  document.head.appendChild(style);
  async function load() {
    const snapshot = await bridge.postMessage({item});
    if (!snapshot) return;
    for (const row of snapshot.marks) mark(row,snapshot.count);
    if (snapshot.waiting) setTimeout(load,5000);
  }
  load();
})();
