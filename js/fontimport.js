// Вариант D: подключение готового шрифта через FontFace и растеризация символов
// в те же образцы с метриками входа/выхода (дальше работает общая склейка).
// Идея FontFace-загрузки — text-to-handwriting (MIT).
// Лицензия: MIT.

import { computeAnchors } from './scan.js';
import { ALL_CHARS, XHEIGHT_CHARS } from './charset.js';

const RENDER_PX = 240;   // размер кегля при растеризации
const BASELINE = 185;    // базовая линия на канвасе
const XHEIGHT_MM = 7;    // условный рост строчных для метрик

/**
 * @param {File} file
 * @param {{sampleLimit?:number}} opts
 * @returns {Promise<{samples:Object<string,Array>, pxPerMM:number, xHeightMM:number, fontName:string}>}
 */
export async function importFontFile(file, opts = {}) {
  const buffer = await file.arrayBuffer();
  const name = file.name.replace(/\.[^.]+$/, '') || 'handwriting';
  const face = new FontFace(name, buffer);
  await face.load();
  document.fonts.add(face);

  const canvas = document.createElement('canvas');
  canvas.width = RENDER_PX;
  canvas.height = RENDER_PX;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const samples = {};
  let xHeightPx = 0;

  for (const ch of ALL_CHARS) {
    ctx.clearRect(0, 0, RENDER_PX, RENDER_PX);
    ctx.fillStyle = '#000';
    ctx.font = `${RENDER_PX * 0.62}px "${name}"`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.fillText(ch, RENDER_PX / 2, BASELINE);
    const res = readSample(ctx, RENDER_PX, RENDER_PX, BASELINE);
    if (!res) continue;
    samples[ch] = [res];
    if (XHEIGHT_CHARS.includes(ch)) {
      const xh = res.baseline - topOf(res);
      if (xh > 0) xHeightPx = Math.max(xHeightPx, xh);
    }
  }
  if (!xHeightPx) xHeightPx = RENDER_PX * 0.42;

  // Переводим пиксели в миллиметры: принимаем рост строчных за XHEIGHT_MM.
  const pxPerMM = xHeightPx / XHEIGHT_MM;
  for (const arr of Object.values(samples)) {
    for (const s of arr) {
      s.w = s.w; // уже в пикселях
      s._pxPerMM = pxPerMM;
    }
  }

  try { document.fonts.delete(face); } catch { /* уже удалён */ }
  void opts;
  return {
    samples,
    pxPerMM,
    xHeightMM: XHEIGHT_MM,
    fontName: name,
    hasCyrillic: Object.keys(samples).some((k) => /[А-Яа-яЁё]/.test(k)),
  };
}

function topOf(sample) {
  for (let y = 0; y < sample.h; y++) {
    for (let x = 0; x < sample.w; x++) if (sample.mask[y * sample.w + x]) return y;
  }
  return 0;
}

function readSample(ctx, w, h, baselineY) {
  const { data } = ctx.getImageData(0, 0, w, h);
  let minX = w, minY = h, maxX = -1, maxY = -1;
  const on = (i) => data[i * 4 + 3] > 40;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (on(y * w + x)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pad = 3;
  const cx0 = Math.max(0, minX - pad);
  const cy0 = Math.max(0, minY - pad);
  const cx1 = Math.min(w, maxX + 1 + pad);
  const cy1 = Math.min(h, maxY + 1 + pad);
  const cw = cx1 - cx0;
  const ch = cy1 - cy0;
  const mask = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) mask[y * cw + x] = on((cy0 + y) * w + (cx0 + x)) ? 1 : 0;
  }
  const anchors = computeAnchors(mask, cw, ch, baselineY - cy0);
  return { mask, w: cw, h: ch, ...anchors };
}
