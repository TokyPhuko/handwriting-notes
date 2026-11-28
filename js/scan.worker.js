// Web Worker: тяжёлая обработка фото шаблона (маркеры, перспектива, бинаризация,
// нарезка ячеек). Держит каноническое изображение листа в памяти для повторных правок.
// Лицензия: MIT.

import {
  toGray, findMarkers, warpToCanonical, binarizeAdaptive, dropSmallComponents,
  cellRects, extractCell, SHEET, PX_PER_MM,
} from './scan.js';
import { templatePageItems } from './template.js';
import { computeAnchors } from './scan.js';

let state = null; // { gray, bin, w, h, page, quad }

function processImage(payload) {
  const { rgba, width, height, pageIndex, quad: manualQuad, options = {} } = payload;
  const gray = toGray(rgba, width, height);

  let quad = manualQuad;
  let markersInfo = null;
  if (!quad) {
    const found = findMarkers(gray, width, height);
    if (found.error) {
      return { ok: false, error: found.error, candidates: found.candidates || [] };
    }
    quad = found.points;
    markersInfo = { ok: true };
  }

  const outW = Math.round(SHEET.w * PX_PER_MM);
  const outH = Math.round(SHEET.h * PX_PER_MM);
  const warped = warpToCanonical(gray, width, height, quad, outW, outH);
  if (!warped) return { ok: false, error: 'Не удалось вычислить перспективное преобразование.' };

  const bin0 = binarizeAdaptive(warped, outW, outH, options);
  const bin = dropSmallComponents(bin0, outW, outH, 14);

  state = { gray: warped, bin, w: outW, h: outH, page: pageIndex };
  const result = extractPageSamples(pageIndex);
  return { ok: true, ...result, markers: markersInfo, canonical: { w: outW, h: outH } };
}

function extractPageSamples(pageIndex) {
  const { bin, w } = state;
  const items = templatePageItems(pageIndex);
  const rects = cellRects(pageIndex, items.length);
  const samples = [];
  let empty = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const rect = rects[i];
    const cell = extractCell(bin, w, rect, 2);
    if (cell.empty) {
      empty++;
      samples.push({ key: item.key, label: item.label, kind: item.kind, empty: true, cellIndex: i, rect: rectFor(i) });
      continue;
    }
    samples.push(sampleFromCell(cell, item, i, rect));
  }
  return { samples, empty, total: items.length };
}

function rectFor(i) {
  const r = cellRects(0, 1)[0];
  void r;
  const P = PX_PER_MM;
  const col = i % SHEET.cols;
  const row = (i / SHEET.cols) | 0;
  return {
    x: (SHEET.gridLeft + col * SHEET.cellW) * P,
    y: (SHEET.gridTop + row * SHEET.cellH) * P,
    w: SHEET.cellW * P,
    h: SHEET.cellH * P,
  };
}

function sampleFromCell(cell, item, cellIndex, rect) {
  const P = PX_PER_MM;
  const baseMM = cell.baseline / P;
  return {
    key: item.key,
    label: item.label,
    kind: item.kind,
    empty: false,
    cellIndex: cellIndex,
    mask: cell.mask,
    w: cell.w,
    h: cell.h,
    entry: { x: cell.entry.x, y: cell.entry.y },
    exit: { x: cell.exit.x, y: cell.exit.y },
    baseline: cell.baseline,
    // Смещение обрезки относительно ячейки — для ручной перекадровки.
    crop: { x: cell.bbox.x - rect.x, y: cell.bbox.y - rect.y, w: cell.w, h: cell.h },
    rect: rectFor(cellIndex),
    baseMM,
  };
}

/** Перекадровка ячейки вручную: rect — в координатах канонического изображения. */
function recrop(pageIndex, cellIndex, rect) {
  if (!state) return { ok: false, error: 'Нет обработанного изображения.' };
  const items = templatePageItems(pageIndex);
  const item = items[cellIndex];
  if (!item) return { ok: false, error: 'Ячейка не найдена.' };
  const P = PX_PER_MM;
  const col = cellIndex % SHEET.cols;
  const row = (cellIndex / SHEET.cols) | 0;
  const gridBaseline = (SHEET.gridTop + row * SHEET.cellH + SHEET.baselineFromTop) * P;
  const baselineY = Number.isFinite(rect.baselineY) ? rect.baselineY : gridBaseline;
  const full = { x: rect.x, y: rect.y, w: rect.w, h: rect.h, baselineY };
  const cell = extractCell(state.bin, state.w, full, 2);
  if (cell.empty) return { ok: true, empty: true, key: item.key, cellIndex, rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } };
  return { ok: true, empty: false, ...sampleFromCell(cell, item, cellIndex, rect) };
}

/** Превью канонического изображения (серое, уменьшенное) для экрана проверки. */
function getPreview(targetW = 1400) {
  if (!state) return null;
  const scale = targetW / state.w;
  const w = Math.round(state.w * scale);
  const h = Math.round(state.h * scale);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(state.h - 1, Math.round(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(state.w - 1, Math.round(x / scale));
      out[y * w + x] = state.gray[sy * state.w + sx];
    }
  }
  return { gray: out, w, h, scale: state.w / w };
}

/** Бинарное превью (чернила) — для отладки. */
function getBinaryPreview(targetW = 1400) {
  if (!state) return null;
  const scale = targetW / state.w;
  const w = Math.round(state.w * scale);
  const h = Math.round(state.h * scale);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(state.h - 1, Math.round(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(state.w - 1, Math.round(x / scale));
      out[y * w + x] = state.bin[sy * state.w + sx] ? 1 : 0;
    }
  }
  return { mask: out, w, h, scale: state.w / w };
}

self.onmessage = (e) => {
  const { id, type, payload } = e.data;
  try {
    let result;
    if (type === 'process') result = processImage(payload);
    else if (type === 'recrop') result = recrop(payload.pageIndex, payload.cellIndex, payload.rect);
    else if (type === 'preview') result = getPreview(payload?.targetW);
    else if (type === 'binaryPreview') result = getBinaryPreview(payload?.targetW);
    else result = { ok: false, error: 'Неизвестная команда: ' + type };
    // postMessage принимает в transfer только ArrayBuffer (не typed array).
    const transfer = [];
    const seen = new Set();
    const offer = (view) => {
      if (!(view instanceof Uint8Array)) return;
      const buf = view.buffer;
      // Передаём только «самостоятельный» буфер целиком; вид в чужом буфере клонируем.
      if (!(buf instanceof ArrayBuffer) || buf.detached) return;
      if (view.byteOffset !== 0 || view.byteLength !== buf.byteLength) return;
      if (seen.has(buf)) return;
      seen.add(buf);
      transfer.push(buf);
    };
    if (result && result.samples) {
      for (const s of result.samples) offer(s.mask);
    }
    offer(result && result.gray);
    offer(result && result.mask);
    self.postMessage({ id, result }, transfer);
  } catch (err) {
    self.postMessage({ id, result: { ok: false, error: String(err && err.message || err) } });
  }
};

void computeAnchors;
