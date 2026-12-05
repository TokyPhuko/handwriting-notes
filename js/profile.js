// Профиль почерка: образцы букв/пар, метрики якорей, хранение и сериализация.
// Лицензия: MIT.

import { base64ToBytes, bytesToBase64, uid } from './util.js';
import { SHEET, PX_PER_MM, computeAnchors } from './scan.js';
import { LOWER, UPPER, DIGITS, PUNCT, LATIN_LOWER, LATIN_UPPER, MATH, PAIRS2, XHEIGHT_CHARS, CHARSET_SIZE } from './charset.js';

/** Новый пустой профиль. */
const ALL_SUPPORTED = LOWER + UPPER + DIGITS + PUNCT + LATIN_LOWER + LATIN_UPPER + MATH;

export function newProfile(name = 'Мой почерк') {
  return {
    id: uid(),
    name,
    version: 1,
    created: new Date().toISOString(),
    modified: new Date().toISOString(),
    // Метрика шаблона, мм (заполняется при распознавании).
    cell: {
      cellW: SHEET.cellW,
      cellH: SHEET.cellH,
      baselineFromTop: SHEET.baselineFromTop,
      pxPerMM: PX_PER_MM,
    },
    // Высота строчных (x-height) в мм по медиане образцов — для масштабирования.
    xHeightMM: 7,
    glyphs: {}, // { 'а': [sample, ...], 'ст': [sample, ...] }
    source: 'template', // 'template' | 'manual' | 'draw' | 'font'
  };
}

/**
 * Образец символа.
 * mask: Uint8Array 0/1 по обрезанному bbox; entry/exit — точки штриха в px маски
 * (ok=false — якорь ненадёжен); baseline — y базовой линии в px маски.
 */
export function makeSample({ mask, w, h, entry, exit, baseline, label, ppm }) {
  return {
    mask: bytesToBase64(mask),
    w, h,
    entry: { x: entry.x, y: entry.y, ok: entry.ok !== false },
    exit: { x: exit.x, y: exit.y, ok: exit.ok !== false },
    baseline,
    ppm: ppm || 10,
    label: label ?? null,
  };
}

/** Опорное разрешение профиля (px на мм) — медиана по образцам. */
export function profilePpm(profile) {
  const vals = [];
  for (const arr of Object.values(profile.glyphs)) {
    for (const s of arr) if (s.ppm) vals.push(s.ppm);
  }
  if (!vals.length) return profile.cell?.pxPerMM || 10;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)];
}

/** Декодировать маску образца. */
export function sampleMask(sample) {
  if (!(sample._mask instanceof Uint8Array)) {
    sample._mask = base64ToBytes(sample.mask);
  }
  return sample._mask;
}

/** Добавить вариант символа (с ограничением числа вариантов). */
export function addSample(profile, key, sample, maxVariants = 4) {
  if (!profile.glyphs[key]) profile.glyphs[key] = [];
  profile.glyphs[key].push(sample);
  if (profile.glyphs[key].length > maxVariants) {
    profile.glyphs[key].splice(0, profile.glyphs[key].length - maxVariants);
  }
  profile.modified = new Date().toISOString();
}

/** Есть ли символ в профиле (с учётом пар). */
export function hasKey(profile, key) {
  return Array.isArray(profile.glyphs[key]) && profile.glyphs[key].length > 0;
}

/** Сколько символов/пар покрыто. */
export function profileStats(profile) {
  const chars = Object.keys(profile.glyphs).filter((k) => k.length === 1);
  const pairs = Object.keys(profile.glyphs).filter((k) => k.length === 2);
  const totalSamples = chars.reduce((n, k) => n + profile.glyphs[k].length, 0)
    + pairs.reduce((n, k) => n + profile.glyphs[k].length, 0);
  const missing = new Set();
  for (const ch of ALL_SUPPORTED) {
    if (!hasKey(profile, ch)) missing.add(ch);
  }
  const missingPairs = PAIRS2.filter((p) => !hasKey(profile, p));
  return {
    chars: chars.length,
    pairs: pairs.length,
    totalSamples,
    missing: Array.from(missing),
    missingPairs,
    coverage: (chars.length / CHARSET_SIZE),
  };
}

/**
 * Оценка высоты строчных (x-height) в мм по образцам «о, с, а, е...».
 * baseline — известная линия ячейки; верх буквы — верх чернил.
 */
export function estimateXHeightMM(profile) {
  const vals = [];
  for (const ch of XHEIGHT_CHARS) {
    for (const s of profile.glyphs[ch] || []) {
      let top = Infinity;
      for (let y = 0; y < s.h; y++) {
        for (let x = 0; x < s.w; x++) {
          if (s.mask[y * s.w + x] === 1) { top = y; break; }
        }
        if (top !== Infinity) break;
      }
      if (top !== Infinity && s.baseline > top) {
        vals.push((s.baseline - top) / (s.ppm || profile.cell?.pxPerMM || PX_PER_MM));
      }
    }
  }
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  const mid = vals[Math.floor(vals.length / 2)];
  return Math.round(mid * 100) / 100;
}

/** Контактный лист всех образцов (для проверки/ZIP). */
export function contactSheet(profile, opts = {}) {
  const keys = Object.keys(profile.glyphs);
  const cols = opts.cols || 12;
  const cell = 72;
  const rows = Math.max(1, Math.ceil(keys.length / cols));
  const canvas = document.createElement('canvas');
  canvas.width = cols * cell;
  canvas.height = rows * cell + 24;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#333333';
  ctx.font = "12px 'Liberation Sans', sans-serif";
  ctx.fillText(`Профиль: ${profile.name} — образцы (${keys.length} символов)`, 8, 16);

  keys.forEach((key, i) => {
    const gx = (i % cols) * cell;
    const gy = 24 + ((i / cols) | 0) * cell;
    ctx.strokeStyle = '#e0e0e0';
    ctx.strokeRect(gx + 0.5, gy + 0.5, cell - 1, cell - 1);
    const s = profile.glyphs[key][0];
    if (s) {
      const k = Math.min((cell - 22) / s.w, (cell - 22) / s.h, 1);
      const dw = s.w * k;
      const dh = s.h * k;
      const img = sampleToImageData(s);
      const tmp = document.createElement('canvas');
      tmp.width = s.w; tmp.height = s.h;
      tmp.getContext('2d').putImageData(img, 0, 0);
      ctx.drawImage(tmp, gx + (cell - dw) / 2, gy + 4, dw, dh);
    }
    ctx.fillStyle = '#333';
    ctx.font = "11px 'Liberation Sans', sans-serif";
    ctx.textAlign = 'center';
    ctx.fillText(key, gx + cell / 2, gy + cell - 7);
    ctx.textAlign = 'left';
  });
  return canvas;
}

/** Образец → ImageData (чернила чёрные, фон прозрачный). */
export function sampleToImageData(sample) {
  const mask = sampleMask(sample);
  const img = new ImageData(sample.w, sample.h);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const on = mask[i];
    img.data[p] = 10;
    img.data[p + 1] = 10;
    img.data[p + 2] = 10;
    img.data[p + 3] = on ? 255 : 0;
  }
  return img;
}

/**
 * Морфологическое утолщение/истончение маски (3×3).
 * radius — в пикселях канонического изображения (positive = утолщение).
 */
export function morphMask(mask, w, h, radius) {
  const r = Math.min(6, Math.round(Math.abs(radius)));
  if (r === 0) return Uint8Array.from(mask);
  let src = Uint8Array.from(mask);
  const dilate = radius > 0;
  for (let step = 0; step < r; step++) {
    const dst = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = dilate ? 0 : 1;
        outer: for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) {
            if (!dilate) { v = 0; break outer; }
            continue;
          }
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) {
              if (!dilate) { v = 0; break outer; }
              continue;
            }
            const sv = src[ny * w + nx];
            if (dilate && sv) { v = 1; break outer; }
            if (!dilate && !sv) { v = 0; break outer; }
          }
        }
        dst[y * w + x] = v;
      }
    }
    src = dst;
  }
  return src;
}

/** Канвас с образцом (в px маски, без перекраски). */
export function sampleCanvas(sample, radius = 0) {
  const key = `c:${radius}`;
  if (sample[key]) return sample[key];
  const mask = radius === 0 ? sampleMask(sample) : morphMask(sampleMask(sample), sample.w, sample.h, radius);
  const canvas = document.createElement('canvas');
  canvas.width = sample.w;
  canvas.height = sample.h;
  const img = new ImageData(sample.w, sample.h);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    img.data[p + 3] = mask[i] ? 255 : 0;
  }
  ctx_fillBlack(canvas.getContext('2d'), img);
  sample[key] = canvas;
  return canvas;
}

function ctx_fillBlack(ctx, img) {
  ctx.putImageData(img, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, img.width, img.height);
  ctx.globalCompositeOperation = 'source-over';
}

/** Перекрасить образцовый канвас в цвет чернил (кешируется). */
export function tintedSampleCanvas(sample, color, radius = 0) {
  const key = `t:${color}:${radius}`;
  if (sample[key]) return sample[key];
  const base = sampleCanvas(sample, radius);
  const canvas = document.createElement('canvas');
  canvas.width = base.width;
  canvas.height = base.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(base, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  sample[key] = canvas;
  return canvas;
}

/** Сериализация профиля в JSON-объект (без внутренних кешей). */
export function profileToJSON(profile) {
  const glyphs = {};
  for (const [k, arr] of Object.entries(profile.glyphs)) {
    glyphs[k] = arr.map((s) => ({
      mask: s.mask, w: s.w, h: s.h,
      entry: { x: s.entry.x, y: s.entry.y, ok: s.entry.ok !== false },
      exit: { x: s.exit.x, y: s.exit.y, ok: s.exit.ok !== false },
      baseline: s.baseline, ppm: s.ppm,
      label: s.label ?? null,
    }));
  }
  return { ...profile, glyphs };
}

/** Восстановление профиля из JSON. */
export function profileFromJSON(obj) {
  const p = newProfile(obj.name || 'Профиль');
  Object.assign(p, obj);
  p.glyphs = obj.glyphs || {};
  // Кеш масок — на будущее (не сериализуются).
  return p;
}

/** Мерж профилей (добавляет недостающие варианты). */
export function mergeProfiles(base, incoming) {
  for (const [k, arr] of Object.entries(incoming.glyphs || {})) {
    if (!base.glyphs[k]) base.glyphs[k] = [];
    for (const s of arr) {
      if (base.glyphs[k].length >= 4) break;
      const dup = base.glyphs[k].some((x) => x.mask === s.mask);
      if (!dup) base.glyphs[k].push(s);
    }
  }
  if (incoming.xHeightMM) base.xHeightMM = incoming.xHeightMM;
  base.source = incoming.source || base.source;
  base.modified = new Date().toISOString();
  return base;
}
