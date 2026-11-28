// Опциональный экспорт TTF (без лигатур, без GSUB) через opentype.js.
// Контуры получаются трассировкой растровой маски (marching squares по рёбрам).
// opentype.js — MIT (vendor/opentype). Лицензия нашего кода: MIT.

import { sampleMask } from './profile.js';

const UPM = 1000;
const XHEIGHT_UNITS = 500;

/** Рёбра контуров из маски (0/1) с ориентацией: внешний контур и дырки — разнонаправленные. */
export function traceContours(mask, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]);
  const adj = new Map();
  const push = (x0, y0, x1, y1) => {
    const k = `${x0},${y0}`;
    let a = adj.get(k);
    if (!a) { a = []; adj.set(k, a); }
    a.push([x1, y1]);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) push(x + 1, y, x, y);       // верхняя грань
      if (!at(x + 1, y)) push(x + 1, y + 1, x + 1, y); // правая
      if (!at(x, y + 1)) push(x, y + 1, x + 1, y + 1); // нижняя
      if (!at(x - 1, y)) push(x, y, x, y + 1);         // левая
    }
  }
  const loops = [];
  while (adj.size) {
    let startKey = null;
    for (const [k, a] of adj) if (a.length) { startKey = k; break; }
    if (!startKey) break;
    const start = startKey.split(',').map(Number);
    const loop = [start];
    let cur = start;
    for (;;) {
      const k = `${cur[0]},${cur[1]}`;
      const a = adj.get(k);
      if (!a || !a.length) break;
      const nxt = a.pop();
      if (!a.length) adj.delete(k);
      cur = nxt;
      loop.push(cur);
      if (cur[0] === start[0] && cur[1] === start[1]) break;
      if (loop.length > w * h + 8) break;
    }
    if (loop.length > 3) loops.push(loop);
  }
  return loops;
}

/** Упрощение Рамера — Дугласа — Пекера. */
export function simplify(points, eps = 0.45) {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = -1;
    let idx = -1;
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const d = Math.abs((px - ax) * dy - (py - ay) * dx) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/**
 * Собрать TTF из профиля (первый вариант каждого символа).
 * @returns {Promise<ArrayBuffer>}
 */
export async function buildTTF(profile, opts = {}) {
  const opentype = await import('../vendor/opentype/opentype.min.mjs');
  const ppm = profile.cell?.pxPerMM || 10;
  const xHeightPx = (profile.xHeightMM || 7) * ppm;
  const scale = XHEIGHT_UNITS / xHeightPx;

  const glyphs = [];
  const push = (g) => glyphs.push(g);

  // .notdef — пустой контур.
  push(new opentype.Glyph({
    name: '.notdef',
    unicode: 0,
    advanceWidth: Math.round(XHEIGHT_UNITS),
    path: new opentype.Path(),
  }));

  const keys = Object.keys(profile.glyphs)
    .filter((k) => k.length === 1 && profile.glyphs[k].length)
    .sort((a, b) => a.codePointAt(0) - b.codePointAt(0));

  for (const key of keys) {
    const sample = profile.glyphs[key][0];
    const mask = sampleMask(sample);
    const { w, h, baseline, exit } = sample;
    const loops = traceContours(mask, w, h);
    const path = new opentype.Path();
    for (const loop of loops) {
      const simplified = simplify(loop, opts.simplify ?? 0.45);
      if (simplified.length < 3) continue;
      if (Math.abs(signedArea(simplified)) < 1.2) continue;
      const pts = simplified.map(([x, y]) => [
        Math.round(x * scale),
        Math.round((baseline - y) * scale),
      ]);
      path.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
      path.close();
    }
    const code = key.codePointAt(0);
    const adv = Math.max(
      Math.round((exit.x + xHeightPx * 0.12) * scale),
      Math.round(XHEIGHT_UNITS * 0.3),
    );
    push(new opentype.Glyph({
      name: code < 128 ? glyphNameFor(key) : `uni${code.toString(16).toUpperCase().padStart(4, '0')}`,
      unicode: code,
      advanceWidth: adv,
      path,
    }));
  }

  // Пробел — отдельный глиф (ширина = средний интервал).
  if (!keys.includes(' ')) {
    push(new opentype.Glyph({
      name: 'space',
      unicode: 32,
      advanceWidth: Math.round(XHEIGHT_UNITS * 0.62),
      path: new opentype.Path(),
    }));
  }

  const font = new opentype.Font({
    familyName: (opts.familyName || profile.name || 'Handwriting').replace(/[^\wА-Яа-яЁё .-]/g, '').slice(0, 40) || 'Handwriting',
    styleName: 'Regular',
    unitsPerEm: UPM,
    ascender: Math.round(XHEIGHT_UNITS * 1.45),
    descender: -Math.round(XHEIGHT_UNITS * 0.55),
    glyphs,
  });
  return font.toArrayBuffer();
}

function glyphNameFor(ch) {
  const basic = {
    ' ': 'space', '.': 'period', ',': 'comma', ':': 'colon', ';': 'semicolon',
    '!': 'exclam', '?': 'question', '-': 'hyphen', '—': 'emdash',
    '(': 'parenleft', ')': 'parenright', '"': 'quotedbl',
    '«': 'guillemotleft', '»': 'guillemotright',
    '%': 'percent', '№': 'numero', '+': 'plus', '=': 'equal', '/': 'slash',
  };
  if (basic[ch]) return basic[ch];
  if (/[0-9]/.test(ch)) return `digit${ch}`;
  return `uni${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
}
