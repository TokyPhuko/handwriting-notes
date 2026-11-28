// Ввод текста: вставка, .txt/.md, PDF (pdf.js). Поиск формул и картинок.
// Лицензия: MIT. pdf.js — Apache-2.0 (vendor/pdfjs).

import { SENTINEL_START, SENTINEL_END } from './layout.js';
import { LOWER, UPPER, DIGITS, PUNCT, LATIN_LOWER, LATIN_UPPER, MATH } from './charset.js';

/** Математические/специальные символы, которые мы не рисуем почерком. */
const MATH_CHARS = '∑∏∫√∞≈≠≤≥±×÷→←↔⇒⇔∂∆∇∀∈∉⊂⊆∪∩αβγδεζηθικλμνξοπρστυφχψωΩ°·';
const MATH_RE = new RegExp(`[${MATH_CHARS.replace(/[\\\]\-^]/g, '\\$&')}]`, 'u');

let measureCanvas = null;

function measureCtx(P) {
  if (!measureCanvas) measureCanvas = document.createElement('canvas');
  measureCanvas.width = 4000;
  measureCanvas.height = 64;
  const ctx = measureCanvas.getContext('2d');
  ctx.font = `${Math.round(P * 9.5)}px 'Liberation Serif', serif`;
  return ctx;
}

/** Ширина спец-вставки в мм (при заданном размере строчных). */
export function measureSpecialWidth(text, sizeMM, P = 4) {
  const ctx = measureCtx(P);
  const w = ctx.measureText(text).width;
  return Math.max(2, w / P * (sizeMM / 7) * 1.05);
}

/** Приведение типографики к поддерживаемому набору символов. */
export function normalizeText(raw) {
  return String(raw)
    .replace(/\u00A0/g, ' ')
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‘’‚]/g, "'")
    .replace(/…/g, '...')
    .replace(/[–−]/g, '-')
    .replace(/Ў/g, 'У'); // редкий вариант
}

/**
 * Разбор текста: формулы и картинки → сентинелы + список specials.
 * @returns {{text:string, specials:Array<{text:string,kind:string,mode:string,widthMM:number}>, found:Array}}
 */
export function analyzeText(rawIn, st) {
  const raw = normalizeText(rawIn);
  const sizeMM = st?.sizeMM ?? 7;
  const specials = [];
  const found = [];
  const out = [];

  const pushSpecial = (text, kind, mode) => {
    const widthMM = measureSpecialWidth(text, sizeMM);
    const index = specials.length;
    specials.push({ text, kind, mode, widthMM });
    found.push({ index, text, kind });
    out.push(`${SENTINEL_START}${index}${SENTINEL_END}`);
    return index;
  };

  const mode = st?.formulaMode || 'font'; // 'font' | 'gap'

  // Картинки: ![alt](url), <img ...>
  const imgRe = /!\[([^\]]*)\]\([^)]*\)|<img\b[^>]*>/gi;
  // Формулы: $$...$$, $...$, \[...\], \(...\)
  const re = /(\$\$[\s\S]+?\$\$)|(\$[^$\n]+?\$)|(\\\[[\s\S]+?\\\])|(\\\([\s\S]+?\\\))|(!\[[^\]]*\]\([^)]*\))|(<img\b[^>]*>)|([∑∏∫√≈≠≤≥±×÷→←↔∂∆∇Ω°][\s\S]{0,40}?[∑∏∫√≈≠≤≥±×÷→←↔∂∆∇Ω°])/g;

  let last = 0;
  let m;
  let imageCounter = 0;
  while ((m = re.exec(raw)) !== null) {
    const token = m[0];
    let kind = 'formula';
    let display = token;
    if (token.startsWith('![') || /^<img/i.test(token)) {
      kind = 'image';
      const alt = /\[([^\]]*)\]/.exec(token);
      const title = /alt\s*=\s*"([^"]*)"/i.exec(token);
      const label = alt?.[1] || title?.[1] || `рисунок ${++imageCounter}`;
      display = `[${label}]`;
    } else {
      display = token.replace(/^\$\$?\s*|\s*\$\$?$/g, '')
        .replace(/^\\\[\s*|\s*\\\]$/g, '')
        .replace(/^\\\(\s*|\s*\\\)$/g, '')
        .trim();
      if (!display) continue;
    }
    // Отступеливаем сентинел, чтобы он был отдельным атомом.
    if (m.index > last) out.push(raw.slice(last, m.index));
    if (out.length && !/^\s$/.test(out[out.length - 1]?.slice(-1) || ' ')) out.push(' ');
    pushSpecial(display, kind, mode);
    out.push(' ');
    last = m.index + token.length;
    void imgRe;
  }
  if (last < raw.length) out.push(raw.slice(last));

  let text = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  // Сентинелы должны стоять отдельно от соседних букв.
  text = text
    .replace(new RegExp(`([^\\s${SENTINEL_START}${SENTINEL_END}])${SENTINEL_START}`, 'g'), '$1 $2')
    .replace(new RegExp(`${SENTINEL_END}([^\\s${SENTINEL_START}${SENTINEL_END}])`, 'g'), '$1 $2');

  return { text, specials, found };
}

/** Проверка: остались ли в тексте неподдерживаемые символы. */
export function findUnsupported(text) {
  const allowed = new Set(Array.from(LOWER + UPPER + DIGITS + PUNCT + LATIN_LOWER + LATIN_UPPER + MATH));
  const bad = new Set();
  for (const ch of Array.from(text)) {
    if (ch === SENTINEL_START || ch === SENTINEL_END) continue;
    if (allowed.has(ch)) continue;
    if (ch.trim() === '' || ch === '\n' || ch === '\t' || ch === '\r') continue;
    bad.add(ch);
  }
  return Array.from(bad);
}

/** Загрузка pdf.js (лениво, чтобы не тормозить старт). */
let pdfjsPromise = null;
async function getPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../vendor/pdfjs/pdf.min.mjs').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

/** Извлечение текста из PDF (в браузере, без сети). */
export async function extractPDFText(arrayBuffer, onProgress = () => {}) {
  const pdfjs = await getPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(arrayBuffer),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    // Собираем строки: группируем по близким y.
    const rows = new Map();
    for (const item of content.items) {
      if (!item.str) continue;
      const y = Math.round(item.transform[5] / 2) * 2;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push({ x: item.transform[4], str: item.str });
    }
    const ys = Array.from(rows.keys()).sort((a, b) => b - a);
    const lines = ys.map((y) => rows.get(y).sort((a, b) => a.x - b.x).map((r) => r.str).join(''));
    pages.push(lines.join('\n'));
    onProgress(i, doc.numPages);
  }
  await doc.destroy();
  return pages.join('\n\n');
}
