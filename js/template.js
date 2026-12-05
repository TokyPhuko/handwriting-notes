// Генерация печатного шаблона образцов: план ячеек + отрисовка на canvas.
// Один и тот же план используется для печати и для нарезки фото (см. scan.js).
// Лицензия: MIT. Идеи (маркеры, серые подписи, направляющие) — handwright (MIT).

import { SHEET, PX_PER_MM } from './scan.js';
import { LOWER, UPPER, DIGITS, PUNCT, LATIN_LOWER, LATIN_UPPER, MATH, PAIRS2 } from './charset.js';

const FONT = "'Liberation Sans', 'DejaVu Sans', 'Noto Sans', sans-serif";
const GRAY_LABEL = '#c4c4c4';   // подпись символа
const GRAY_BASE = '#cfcfcf';    // базовая линия
const GRAY_TICK = '#b9b9b9';    // метки входа/выхода

const TITLE_Y = 22.5;
const HINT_Y = 27.0;
const HINT2_Y = 30.4;

/**
 * План шаблона: последовательность ячеек по страницам.
 * kind: 'char' | 'pair' | 'free'
 */
export function buildTemplatePlan() {
  const items = [];
  const addChar = (ch, n) => { for (let i = 0; i < n; i++) items.push({ kind: 'char', key: ch, label: ch }); };
  const addPair = (p, n) => { for (let i = 0; i < n; i++) items.push({ kind: 'pair', key: p, label: p }); };

  // 3 повтора для строчных, 2 для остальных (как в handwright: lc×3, uc/digits×2).
  for (const ch of LOWER) addChar(ch, 3);
  for (const d of DIGITS) addChar(d, 2);
  for (const p of PUNCT) addChar(p, 2);
  for (const ch of UPPER) addChar(ch, 2);
  for (const p of PAIRS2) addPair(p, 2);
  // Английский и математические символы — тоже почерком.
  for (const ch of LATIN_LOWER + LATIN_UPPER) addChar(ch, 2);
  for (const ch of MATH) addChar(ch, 2);

  const perPage = SHEET.cols * SHEET.rows;
  const pages = [];
  for (let i = 0; i < items.length; i += perPage) {
    pages.push(items.slice(i, i + perPage));
  }
  pages.push([]); // чистый белый лист в конце — для черновика/свободной записи
  return pages;
}

/** Полное число листов шаблона. */
export function templatePageCount() {
  return buildTemplatePlan().length;
}

/** Содержимое одной страницы шаблона (свободные ячейки в конце не рисуем). */
export function templatePageItems(pageIndex) {
  const pages = buildTemplatePlan();
  return pages[pageIndex] || [];
}

/**
 * Рисует страницу шаблона на canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} pageIndex
 * @param {number} pxPerMM
 * @param {{withHints?:boolean, page:number, total:number}} opts
 */
export function paintTemplatePage(ctx, pageIndex, pxPerMM, opts = {}) {
  const P = pxPerMM;
  const W = SHEET.w * P;
  const H = SHEET.h * P;
  const items = templatePageItems(pageIndex);
  const total = opts.total ?? templatePageCount();

  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // Последняя страница плана — просто чистый лист, без маркеров и подписей.
  if (!items.length) {
    ctx.restore();
    return;
  }

  // Угловые маркеры (заливка — для распознавания перспективы).
  ctx.fillStyle = '#000000';
  const corners = [SHEET.markerTL, SHEET.markerTR, SHEET.markerBR, SHEET.markerBL];
  for (const c of corners) {
    ctx.fillRect(c.x * P, c.y * P, SHEET.markerSize * P, SHEET.markerSize * P);
  }

  // Заголовок и инструкция.
  ctx.fillStyle = '#222222';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `${4.6 * P}px ${FONT}`;
  ctx.fillText(`Шаблон образцов почерка — страница ${pageIndex + 1} из ${total}`, SHEET.gridLeft * P, TITLE_Y * P);
  ctx.fillStyle = '#555555';
  ctx.font = `${2.8 * P}px ${FONT}`;
  ctx.fillText('Пишите как в слове: вход слева, выход справа, основание на серой линии.', SHEET.gridLeft * P, HINT_Y * P);
  ctx.font = `${2.5 * P}px ${FONT}`;
  ctx.fillText('Заполните повторы: 2–3 варианта каждого символа. Русский, английский, математика.', SHEET.gridLeft * P, HINT2_Y * P);

  // Ячейки.
  for (let i = 0; i < items.length && i < SHEET.cols * SHEET.rows; i++) {
    const col = i % SHEET.cols;
    const row = (i / SHEET.cols) | 0;
    const x = SHEET.gridLeft + col * SHEET.cellW;
    const y = SHEET.gridTop + row * SHEET.cellH;
    const baseY = y + SHEET.baselineFromTop;
    const item = items[i];

    // Подпись символа (светло-серая — фильтруется при бинаризации).
    ctx.fillStyle = GRAY_LABEL;
    ctx.font = `${3.0 * P}px ${FONT}`;
    ctx.fillText(item.label, (x + 0.9) * P, (y + 3.0) * P);

    // Базовая линия.
    ctx.strokeStyle = GRAY_BASE;
    ctx.lineWidth = Math.max(1, 0.18 * P);
    ctx.beginPath();
    ctx.moveTo((x + 0.8) * P, baseY * P);
    ctx.lineTo((x + SHEET.cellW - 0.8) * P, baseY * P);
    ctx.stroke();

    // Метки входа/выхода (короткие вертикали на краях ячейки).
    ctx.strokeStyle = GRAY_TICK;
    ctx.lineWidth = Math.max(1, 0.18 * P);
    ctx.beginPath();
    ctx.moveTo((x + 0.9) * P, (baseY - 1.2) * P);
    ctx.lineTo((x + 0.9) * P, (baseY + 1.2) * P);
    ctx.moveTo((x + SHEET.cellW - 0.9) * P, (baseY - 1.2) * P);
    ctx.lineTo((x + SHEET.cellW - 0.9) * P, (baseY + 1.2) * P);
    ctx.stroke();
  }

  ctx.restore();
}

/** Создать canvas страницы шаблона. */
export function makeTemplateCanvas(pageIndex, pxPerMM = 4, total) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(SHEET.w * pxPerMM);
  canvas.height = Math.round(SHEET.h * pxPerMM);
  paintTemplatePage(canvas.getContext('2d'), pageIndex, pxPerMM, { total });
  return canvas;
}

/** Экспорт шаблона в PDF (300 dpi, JPEG-страницы). */
export async function exportTemplatePDF() {
  const DPI = 300;
  const P = DPI / 25.4;
  const plan = buildTemplatePlan();
  const jsPDF = window.jspdf?.jsPDF || window.jsPDF;
  if (!jsPDF) throw new Error('jsPDF не загружен');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });

  for (let i = 0; i < plan.length; i++) {
    const canvas = makeTemplateCanvas(i, P, plan.length);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    if (i > 0) doc.addPage();
    doc.addImage(dataUrl, 'JPEG', 0, 0, SHEET.w, SHEET.h, undefined, 'FAST');
    canvas.width = canvas.height = 0;
  }
  return doc;
}
