// Small vector prints for books without cover art. Share paths across the shelf.
import { escapeHTML } from "./shared.mjs";

const strokes = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join("");
const prints = [
  // Lake
  `<circle cx="112" cy="116" r="28" fill="var(--sun)"/>
   <path d="M0 116Q56 163 104 146T180 110V240H0Z" fill="var(--land)"/>
   <path d="${strokes(30, i => `M-5 ${119+i*5}q60 ${47-i} 113 30t80 -39`)}" stroke="currentColor" opacity=".7"/>`,
  // Eclipse
  `<circle cx="94" cy="168" r="62" fill="var(--land)"/>
   <circle cx="75" cy="149" r="39" fill="var(--sun)"/>
   <g transform="rotate(-35 91 165)" stroke="currentColor">${strokes(16, i => `<ellipse cx="91" cy="165" rx="${75+i*3}" ry="${8+i*2}"/>`)}</g>`,
  // Peaks
  `<circle cx="52" cy="123" r="23" fill="var(--sun)"/>
   <path d="M0 202L134 92L180 160V240H0Z" fill="var(--land)"/>
   <path d="${strokes(32, i => `M-1 ${150+i*3}L52 ${134+i*4}l38 34 90 -60`)}" stroke="currentColor"/>`,
  // Reeds
  `<circle cx="91" cy="171" r="66" fill="var(--sun)"/>
   <path d="M-10 240Q0 115 96 98Q96 198 0 240M180 240Q100 220 92 152Q182 175 180 240" fill="var(--land)"/>
   <path d="${strokes(21, i => `M${-23+i*4} 240Q${19+i*5} 114 128 104M105 240Q${100+i*3} 180 180 ${132+i*5}`)}" stroke="currentColor"/>`,
];

export function jacket(title, author) {
  const letters = Array.from(title || "间");
  const seed = letters.reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0);
  const size = letters.length > 22 ? "long-title" : letters.length > 5 ? "medium-title" : "";
  return `<span class="jacket" data-ink="${seed % 8}">
    <svg viewBox="0 0 180 240" fill="none" style="stroke:none;stroke-width:.88" aria-hidden="true">${prints[(seed >>> 4) % prints.length]}</svg>
    <span class="cover-title ${size}">${escapeHTML(title)}</span>
    <span class="cover-author">${escapeHTML(author)}</span>
  </span>`;
}
