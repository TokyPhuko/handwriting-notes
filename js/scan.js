// Обработка фото/скана шаблона. Чистые функции над Uint8Array/Uint8ClampedArray,
// работают и в main-потоке, и в Web Worker.
// Лицензия: MIT (см. LICENSE). Идеи (маркеры + гомография + адаптивный порог) —
// по репозиториям handwright/handwrite (MIT), см. RESEARCH.md.

/** Геометрия шаблона (мм). Должна совпадать с template.js. */
export const SHEET = {
  w: 210,
  h: 297,
  markerSize: 10,      // мм, залитый квадрат
  markerTL: { x: 8, y: 8 },
  markerTR: { x: 192, y: 8 },
  markerBR: { x: 192, y: 283 },
  markerBL: { x: 8, y: 283 },
  gridLeft: 15,
  gridTop: 32,
  cellW: 13,
  cellH: 14,
  cols: 13,
  rows: 17,
  baselineFromTop: 10, // мм от верха ячейки до базовой линии
};

export const PX_PER_MM = 10; // разрешение канонического изображения листа

/** Серый уровень (0..255) из RGBA. */
export function toGray(rgba, w, h) {
  const out = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  }
  return out;
}

/**
 * Поиск четырёх залитых квадратов-маркеров.
 * Возвращает { points: [TL,TR,BR,BL] } в координатах исходного изображения
 * или { error } с описанием и { candidates } для ручной подстройки.
 */
export function findMarkers(gray, w, h) {
  // 1. Уменьшаем для скорости (бокс-фильтр).
  const scale = Math.max(1, Math.ceil(w / 1000));
  const dw = Math.floor(w / scale);
  const dh = Math.floor(h / scale);
  const small = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sum = 0;
      for (let dy = 0; dy < scale; dy++) {
        const sy = y * scale + dy;
        if (sy >= h) continue;
        for (let dx = 0; dx < scale; dx++) {
          const sx = x * scale + dx;
          if (sx >= w) continue;
          sum += gray[sy * w + sx];
        }
      }
      small[y * dw + x] = sum / (scale * scale);
    }
  }

  // 2. Порог: тёмное = кандидат.
  const bin = new Uint8Array(dw * dh);
  for (let i = 0; i < bin.length; i++) bin[i] = small[i] < 140 ? 1 : 0;

  // 3. Связные компоненты (8-связность), BFS со стеком.
  const labels = new Int32Array(dw * dh).fill(-1);
  const stack = new Int32Array(dw * dh);
  const minArea = Math.max(16, 0.0004 * dw * dh);
  const comps = [];
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || labels[i] >= 0) continue;
    const id = comps.length;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = id;
    let area = 0, minX = dw, minY = dh, maxX = 0, maxY = 0;
    let sumX = 0, sumY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const px = p % dw;
      const py = (p / dw) | 0;
      area++;
      sumX += px; sumY += py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= dh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= dw) continue;
          const np = ny * dw + nx;
          if (bin[np] && labels[np] < 0) {
            labels[np] = id;
            stack[sp++] = np;
          }
        }
      }
    }
    comps.push({
      id, area, minX, minY, maxX, maxY,
      bw: maxX - minX + 1, bh: maxY - minY + 1,
      cx: sumX / area, cy: sumY / area,
      pixels: [],
    });
  }

  // 4. Фильтр: почти сплошной квадрат разумного размера.
  const minDim = Math.min(dw, dh);
  const cand = comps.filter((c) => {
    if (c.area < minArea) return false;
    const aspect = c.bw / c.bh;
    if (aspect < 0.6 || aspect > 1.7) return false;
    const fill = c.area / (c.bw * c.bh);
    if (fill < 0.72) return false;
    const dim = (c.bw + c.bh) / 2;
    if (dim < 0.012 * minDim || dim > 0.25 * minDim) return false;
    return true;
  });

  if (cand.length < 4) {
    return {
      error: `Найдено маркеров: ${cand.length} из 4. Сфотографируйте лист целиком при ровном освещении или отметьте углы вручную.`,
      candidates: cand.map((c) => ({ cx: c.cx * scale, cy: c.cy * scale, area: c.area * scale * scale })),
      scale,
    };
  }

  // 5. Назначение маркеров углам листа: берём 4 лучших кандидата,
  //    каждый — ближайший к своему углу (по центру), с учётом «квадратности».
  const score = (c) => {
    const aspect = c.bw / c.bh;
    const fill = c.area / (c.bw * c.bh);
    return fill * (1 - Math.min(1, Math.abs(1 - aspect)));
  };
  const sorted = cand.slice().sort((a, b) => score(b) - score(a));
  const corners = [
    { key: 'TL', x: 0, y: 0 },
    { key: 'TR', x: dw, y: 0 },
    { key: 'BR', x: dw, y: dh },
    { key: 'BL', x: 0, y: dh },
  ];
  const used = new Set();
  const chosen = {};
  for (const corner of corners) {
    let best = null;
    let bestD = Infinity;
    for (const c of sorted) {
      if (used.has(c.id)) continue;
      const d = Math.hypot(c.cx - corner.x, c.cy - corner.y);
      const norm = d / minDim + (1 - score(c)) * 0.5;
      if (norm < bestD) { bestD = norm; best = c; }
    }
    if (best) { used.add(best.id); chosen[corner.key] = best; }
  }
  if (Object.keys(chosen).length < 4) {
    return {
      error: 'Не удалось назначить все четыре маркера. Отметьте углы листа вручную.',
      candidates: cand.map((c) => ({ cx: c.cx * scale, cy: c.cy * scale })),
      scale,
    };
  }

  // 6. Внешний угол каждого квадрата: экстремумы x±y (квадрат повёрнут — bbox не годится).
  const points = {};
  for (const [key, c] of Object.entries(chosen)) {
    const pixels = [];
    for (let y = c.minY; y <= c.maxY; y++) {
      for (let x = c.minX; x <= c.maxX; x++) {
        if (labels[y * dw + x] === c.id) pixels.push([x, y]);
      }
    }
    if (pixels.length < 4) return { error: 'Маркер повреждён.', scale };
    let ext = [pixels[0], pixels[0], pixels[0], pixels[0]];
    let v = [Infinity, -Infinity, -Infinity, Infinity]; // min(x+y), max(x−y), max(x+y), min(x−y)
    for (const [px, py] of pixels) {
      const s = px + py;
      const d = px - py;
      if (s < v[0]) { v[0] = s; ext[0] = [px, py]; }
      if (d > v[1]) { v[1] = d; ext[1] = [px, py]; }
      if (s > v[2]) { v[2] = s; ext[2] = [px, py]; }
      if (d < v[3]) { v[3] = d; ext[3] = [px, py]; }
    }
    // Внешний угол = ближайший к соответствующему углу изображения.
    const target = corners.find((x) => x.key === key);
    let best = ext[0];
    let bestD = Infinity;
    for (const e of ext) {
      const d = Math.hypot(e[0] - target.x, e[1] - target.y);
      if (d < bestD) { bestD = d; best = e; }
    }
    points[key] = { x: best[0] * scale, y: best[1] * scale };
  }

  return {
    points: [points.TL, points.TR, points.BR, points.BL],
    raw: chosen,
  };
}

/** Решение 8×8 системы методом Гаусса (матрица 8×9). */
function solve8(a, b) {
  const n = 8;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-12) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    const d = m[col][col];
    for (let j = col; j <= n; j++) m[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) m[r][j] -= f * m[col][j];
    }
  }
  return m.map((row) => row[n]);
}

/**
 * Гомография, отображающая точки канонического листа `dst` в исходное `src`.
 * Возвращает [h0..h7] (h8=1) или null.
 */
export function computeHomography(dst, src) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dst[i];
    const { x, y } = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  return solve8(A, b);
}

export function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + 1;
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/**
 * Перспективное выравнивание: канонический лист outW×outH → серое изображение.
 * srcQuad — 4 угла (TL,TR,BR,BL) на исходном фото.
 */
export function warpToCanonical(gray, w, h, srcQuad, outW, outH) {
  const dstQuad = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const H = computeHomography(dstQuad, srcQuad);
  if (!H) return null;
  const out = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const wq = H[6] * x + H[7] * y + 1;
      const sx = (H[0] * x + H[1] * y + H[2]) / wq;
      const sy = (H[3] * x + H[4] * y + H[5]) / wq;
      out[y * outW + x] = sampleBilinear(gray, w, h, sx, sy);
    }
  }
  return out;
}

export function sampleBilinear(img, w, h, x, y) {
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x > w - 1) x = w - 1;
  if (y > h - 1) y = h - 1;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = x - x0;
  const fy = y - y0;
  const a = img[y0 * w + x0];
  const b = img[y0 * w + x1];
  const c = img[y1 * w + x0];
  const d = img[y1 * w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/**
 * Адаптивная бинаризация: чернила = тёмное относительно локального среднего.
 * Печатные серые подписи (≈200) и базовые линии (≈208) отфильтровываются.
 * Возвращает Uint8Array (1 — чернила).
 */
export function binarizeAdaptive(gray, w, h, opts = {}) {
  const inkMax = opts.inkMax ?? 180;      // потолок порога
  const inkMin = opts.inkMin ?? 115;      // пол порога (в тенях)
  const delta = opts.delta ?? 45;         // насколько ниже локального среднего
  const win = opts.window ?? 41;          // окно (нечётное)

  // Локальное среднее через интегральную сумму.
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += gray[y * w + x];
      integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
    }
  }
  const half = win >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(h - 1, y + half);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(w - 1, x + half);
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      const sum = integral[(y1 + 1) * (w + 1) + (x1 + 1)]
        - integral[y0 * (w + 1) + (x1 + 1)]
        - integral[(y1 + 1) * (w + 1) + x0]
        + integral[y0 * (w + 1) + x0];
      const mean = sum / area;
      let thr = mean - delta;
      if (thr > inkMax) thr = inkMax;
      if (thr < inkMin) thr = inkMin;
      out[y * w + x] = gray[y * w + x] < thr ? 1 : 0;
    }
  }
  return out;
}

/** Удаление мелких связных компонент (пятен/грязи). */
export function dropSmallComponents(bin, w, h, minArea = 12) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const remove = [];
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || labels[i] >= 0) continue;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = 1;
    const cells = [];
    while (sp > 0) {
      const p = stack[--sp];
      cells.push(p);
      const px = p % w;
      const py = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx;
          if (nx < 0 || nx >= w) continue;
          const np = ny * w + nx;
          if (bin[np] && labels[np] < 0) { labels[np] = 1; stack[sp++] = np; }
        }
      }
    }
    if (cells.length < minArea) remove.push(cells);
  }
  const out = Uint8Array.from(bin);
  for (const cells of remove) for (const p of cells) out[p] = 0;
  return out;
}

/** Ячейки сетки шаблона в координатах канонического изображения (px). */
export function cellRects(pageIndex, count) {
  const cells = [];
  const P = PX_PER_MM;
  void pageIndex; // геометрия сетки одинакова на всех страницах
  for (let i = 0; i < count; i++) {
    const idx = i;
    const col = idx % SHEET.cols;
    const row = (idx / SHEET.cols) | 0;
    cells.push({
      index: idx,
      x: (SHEET.gridLeft + col * SHEET.cellW) * P,
      y: (SHEET.gridTop + row * SHEET.cellH) * P,
      w: SHEET.cellW * P,
      h: SHEET.cellH * P,
      baselineY: (SHEET.gridTop + row * SHEET.cellH + SHEET.baselineFromTop) * P,
    });
  }
  return cells;
}

/**
 * Вырезка одной ячейки: возвращает { mask, w, h, bbox, empty, entry, exit, base }.
 * mask — Uint8Array (0/1) по bounding-box чернил с отступом pad.
 */
export function extractCell(bin, imgW, rect, pad = 2) {
  const x0 = Math.max(0, rect.x | 0);
  const y0 = Math.max(0, rect.y | 0);
  const x1 = Math.min(imgW, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(bin.length / imgW, Math.ceil(rect.y + rect.h));

  let minX = x1, minY = y1, maxX = -1, maxY = -1;
  for (let y = y0; y < y1; y++) {
    const row = y * imgW;
    for (let x = x0; x < x1; x++) {
      if (bin[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { empty: true };

  const cx0 = Math.max(x0, minX - pad);
  const cy0 = Math.max(y0, minY - pad);
  const cx1 = Math.min(x1, maxX + 1 + pad);
  const cy1 = Math.min(y1, maxY + 1 + pad);
  const w = cx1 - cx0;
  const h = cy1 - cy0;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const src = (cy0 + y) * imgW + cx0;
    for (let x = 0; x < w; x++) mask[y * w + x] = bin[src + x];
  }

  const anchors = computeAnchors(mask, w, h, rect.baselineY - cy0);
  return {
    mask, w, h, empty: false,
    bbox: { x: cx0, y: cy0, w, h },
    ...anchors,
  };
}

function medianOf(values) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return s[(s.length - 1) >> 1];
}

/**
 * Точки входа/выхода штриха и позиция базовой линии (в координатах маски).
 *
 * Ищем не просто крайний столбец чернил, а ближайший к краю столбец, у которого
 * середина лежит у базовой линии. Так точка, случайно попавшая на крючок/точку
 * выше линии, не становится якорем и не «дёргает» следующую букву.
 * ok=false означает, что у линии не нашлось чернил: такой стык пропускается.
 */
export function computeAnchors(mask, w, h, base) {
  const band = Math.max(2, Math.round(h * 0.12)); // зона у линии, px
  const scanSide = (fromLeft) => {
    const maxStep = Math.max(1, Math.round(w * 0.3));
    let fallback = null;
    for (let step = 0; step < maxStep; step++) {
      const x = fromLeft ? step : w - 1 - step;
      const ys = [];
      for (let y = 0; y < h; y++) if (mask[y * w + x]) ys.push(y);
      if (!ys.length) continue;
      const y = medianOf(ys);
      if (!fallback) fallback = { x, y, ok: false };
      if (base == null || Math.abs(y - base) <= band) return { x, y, ok: true };
    }
    return fallback || { x: fromLeft ? 0 : w - 1, y: base ?? h / 2, ok: false };
  };
  return {
    entry: scanSide(true),
    exit: scanSide(false),
    baseline: base ?? h,
  };
}
