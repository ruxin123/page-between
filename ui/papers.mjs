import { escapeHTML as esc, icon } from "./shared.mjs";

export const paperFilters = `<div class="paper-filters source-rank-controls" role="group" aria-label="论文筛选" hidden>
  <div class="source-choice"><select name="field" aria-label="检索范围">
    <option value="all">全部字段</option><option value="title">标题</option><option value="author">作者</option>
  </select></div>
  <div class="source-choice"><select name="category" aria-label="学科">
    <option value="">全部学科</option>
    <option value="cs.AI">人工智能</option><option value="cs.LG">机器学习</option><option value="cs.CL">计算语言学</option>
    <option value="cs.CV">计算机视觉</option><option value="cs.RO">机器人学</option><option value="cs.IR">信息检索</option>
    <option value="math.AG">代数几何</option><option value="math.NT">数论</option><option value="math.PR">概率论</option>
    <option value="stat.ML">统计学习</option><option value="quant-ph">量子物理</option><option value="astro-ph.GA">星系天体物理</option>
    <option value="q-bio.NC">神经元与认知</option><option value="econ.EM">计量经济学</option>
  </select></div>
  <div class="source-choice"><select name="sort" aria-label="论文排序">
    <option value="relevance">默认排序</option><option value="latest">最新优先</option>
  </select></div>
</div>`;

// Small geometric plates derived from the identifier, stable across search and detail.
function plate(row) {
  const seed = Array.from(row.ref).reduce((n, c) => (31 * n + c.charCodeAt(0)) % 997, 0);
  const radius = 9 + seed % 9;
  const paths = Array.from({ length: 16 }, (_, i) => {
    switch (seed % 4) {
      case 0: return `<ellipse rx="37" ry="${radius}" transform="rotate(${i * 11.25})"/>`;
      case 1: return `<path d="M-54 ${i * 2 - 10}C-10 ${i * 4 - 87} 0 ${i * 2 + 65} 54 ${i * 4 - 53}"/>`;
      case 2: return `<rect x="-26" y="-26" width="52" height="52" transform="rotate(${i * 5.625}) scale(${1 - i * .036})"/>`;
      default: return `<ellipse rx="${radius + 5}" ry="32" transform="rotate(-42) translate(${i * 2 - 15} 0)"/>`;
    }
  }).join("");
  return `<svg class="paper-plate" data-tone="${seed % 5}" viewBox="-48 -48 96 96" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-width=".85" opacity=".83">${paths}</g>
    <circle cx="${seed % 4 === 1 ? 25 : 0}" cy="${seed % 4 === 1 ? -22 : 0}" r="5" fill="var(--dot)"/>
  </svg>`;
}

function facts(row, detail = false) {
  const id = row.ref.slice(6);
  const tags = (row.categories || []).slice(0, detail ? undefined : 1);
  return `<span class="paper-facts">
    ${tags.map(tag => `<span>${esc(tag)}</span>`).join("")}
    ${row.published ? `<time>${esc(row.published)}</time>` : ""}
    ${detail ? `<a href="https://arxiv.org/abs/${esc(id)}" target="_blank" rel="noopener noreferrer">arXiv:${esc(id)} ↗</a>` : `<span>arXiv:${esc(id)}</span>`}
  </span>`;
}

export function paperRow(row, index) {
  return `<button class="source-result paper-row" data-index="${index}">
    ${plate(row)}
    <span>${facts(row)}<strong>${esc(row.title)}</strong>
      <small>${esc(row.author)}</small>
    </span>${icon("forward")}
  </button>`;
}

export function paperDetail(row, controls) {
  return `<div class="source-detail-hero paper-hero">
    ${plate(row)}
    <div class="source-detail-title">
      ${facts(row, true)}<h1 tabindex="-1">${esc(row.title)}</h1>
      <p class="source-author">${esc(row.author)}</p>${controls}
    </div>
  </div>
  <div class="source-detail-body paper-body">${row.description ? `<section class="source-description"><h2>摘要</h2><p>${esc(row.description)}</p></section>` : ""}</div>`;
}
