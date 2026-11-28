// Экспорт: многостраничный PDF (300 dpi) и PNG страниц.
// Лицензия: MIT.

import { SHEET } from './scan.js';
import { renderPageCanvas } from './render.js';
import { downloadBlob, downloadBytes } from './util.js';

export const EXPORT_DPI = 300;

/** Уступаем главному потоку, чтобы интерфейс не подвисал. */
const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

function getJsPDF() {
  const ctor = window.jspdf?.jsPDF || window.jsPDF;
  if (!ctor) throw new Error('jsPDF не загружен');
  return ctor;
}

/**
 * Многостраничный PDF.
 * @param {Array} pages страницы из layoutDocument
 * @param {object} st настройки
 * @param {(done:number,total:number)=>void} onProgress
 */
export async function exportPDF(pages, st, onProgress = () => {}) {
  const P = EXPORT_DPI / 25.4;
  const doc = new (getJsPDF())({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
  for (let i = 0; i < pages.length; i++) {
    const canvas = renderPageCanvas(pages[i], st, P);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.94);
    if (i > 0) doc.addPage();
    doc.addImage(dataUrl, 'JPEG', 0, 0, SHEET.w, SHEET.h, undefined, 'FAST');
    canvas.width = canvas.height = 0;
    onProgress(i + 1, pages.length);
    await yieldFrame();
  }
  return doc;
}

/** Скачать PDF. */
export async function downloadPDF(pages, st, filename = 'konспект.pdf', onProgress) {
  const doc = await exportPDF(pages, st, onProgress);
  const blob = doc.output('blob');
  downloadBlob(blob, filename);
}

/** PNG одной страницы. */
export function renderPagePNG(page, st, dpi = EXPORT_DPI) {
  const P = dpi / 25.4;
  const canvas = renderPageCanvas(page, st, P);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Не удалось получить PNG'));
      canvas.width = canvas.height = 0;
    }, 'image/png');
  });
}

/** Скачать все страницы PNG (по одной). */
export async function downloadPNGs(pages, st, baseName = 'konспект', onProgress = () => {}) {
  const out = [];
  for (let i = 0; i < pages.length; i++) {
    const blob = await renderPagePNG(pages[i], st);
    const name = `${baseName}-${String(i + 1).padStart(2, '0')}.png`;
    out.push({ name, blob });
    downloadBlob(blob, name);
    onProgress(i + 1, pages.length);
    await yieldFrame();
  }
  return out;
}

/** Собрать PDF в байты (без скачивания) — нужно для тестов. */
export async function pdfBytes(pages, st) {
  const doc = await exportPDF(pages, st);
  return doc.output('arraybuffer');
}
