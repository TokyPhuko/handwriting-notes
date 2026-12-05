// Укладка текста: разбиение на единицы (буквы/пары), слияние по якорям,
// перенос по словам, разделение на страницы. Чистые функции — тестируются в Node.
// Лицензия: MIT. Идея «вход/выход штриха вместо кернинга» — handwritinggenerator
// (лицензия не указана, использована только как идея), см. RESEARCH.md.

import { PAIRS2 } from './charset.js';
import { clamp, lerp, mulberry32 } from './util.js';

export const SENTINEL_START = '\u0001';
export const SENTINEL_END = '\u0002';

function median(values) {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[(s.length - 1) >> 1];
}

/**
 * Метрики профиля → миллиметры с учётом целевого размера строчных.
 *
 * Высоту точек входа/выхода берём как медиану по вариантам символа: отдельный
 * «кривой» образец не должен смещать всю строку при склейке. Горизонтальные x
 * остаются индивидуальными — это реальная ширина конкретного начертания.
 */
export function buildGlyphTable(profile, sizeMM) {
  const k = sizeMM / (profile.xHeightMM || 7);
  const fallbackPpm = profile.cell?.pxPerMM || 10;
  const table = {};
  for (const [key, arr] of Object.entries(profile.glyphs)) {
    if (!Array.isArray(arr) || !arr.length) continue;
    const list = arr
      .filter((s) => s && Number.isFinite(s.w) && Number.isFinite(s.h)
        && s.entry && s.exit && Number.isFinite(s.entry.x) && Number.isFinite(s.entry.y)
        && Number.isFinite(s.exit.x) && Number.isFinite(s.exit.y))
      .map((s) => {
        const ppm = s.ppm || fallbackPpm;
        const base = (Number.isFinite(s.baseline) ? s.baseline : s.h) / ppm * k;
        return {
          sample: s,
          w: (s.w / ppm) * k,
          h: (s.h / ppm) * k,
          base,
          entry: { x: (s.entry.x / ppm) * k, y: (s.entry.y / ppm) * k, ok: s.entry.ok !== false },
          exit: { x: (s.exit.x / ppm) * k, y: (s.exit.y / ppm) * k, ok: s.exit.ok !== false },
        };
      });
    if (!list.length) continue;
    const good = list.filter((g) => g.entry.ok && g.exit.ok);
    const basis = good.length ? good : list;
    const entryOff = clamp(median(basis.map((g) => g.entry.y - g.base)), -1.2, 1.2);
    const exitOff = clamp(median(basis.map((g) => g.exit.y - g.base)), -1.2, 1.2);
    for (const g of list) {
      g.entry.y = g.base + entryOff;
      g.exit.y = g.base + exitOff;
    }
    table[key] = list;
  }
  return table;
}

/**
 * Разбиение слова на единицы: длинные пары из профиля берутся целиком.
 * @returns {{key:string, kind:'pair'|'char'}[]}
 */
export function segmentWord(word, table) {
  const chars = Array.from(word);
  const units = [];
  let i = 0;
  while (i < chars.length) {
    if (i + 1 < chars.length) {
      const pair = chars[i] + chars[i + 1];
      if (table[pair]) {
        units.push({ key: pair, kind: 'pair' });
        i += 2;
        continue;
      }
    }
    units.push({ key: chars[i], kind: 'char' });
    i += 1;
  }
  return units;
}

/** Есть ли в профиле все буквы слова (для подсветки непокрытых). */
export function missingChars(word, table) {
  const out = new Set();
  for (const ch of Array.from(word)) {
    if (ch === SENTINEL_START || ch === SENTINEL_END) continue;
    if (!table[ch] && !PAIRS2.includes(ch)) out.add(ch);
  }
  return out;
}

/**
 * Расстановка единиц слова «по якорям».
 * @param {{key:string}[]} units
 * @param {object} table
 * @param {object} opts {overlapMM, anchorStrength, anchorClampMM, rejectJoinMM, skipJoinGapMM, jitterBaselineMM, rng, lastVariant}
 * @returns {{placements:Array, minX:number, maxX:number, width:number}}
 */
export function joinUnits(units, table, opts = {}) {
  const overlap = opts.overlapMM ?? 0.6;
  const strength = opts.anchorStrength ?? 0.65;
  const clampMM = opts.anchorClampMM ?? 2.2;
  const rejectMM = opts.rejectJoinMM ?? 0.8;
  const skipGap = opts.skipJoinGapMM ?? 0.5;
  const jitter = opts.jitterBaselineMM ?? 0;
  const rng = opts.rng || Math.random;
  const lastVariant = opts.lastVariant || {};

  const placements = [];
  let prevExit = null;
  let minX = 0;
  let maxX = 0;
  // Вертикальная поправка стыка НЕ передаётся дальше: иначе ошибки складываются
  // и буквы уезжают всё выше/ниже. Храним её как общее для слова смещение.
  let anchorCorr = 0;
  const missingAdv = opts.missingAdvanceMM ?? 3;

  for (let i = 0; i < units.length; i++) {
    const key = units[i].key;
    const variants = table[key];
    if (!variants || !variants.length) {
      // Нет образца — оставляем пустое место той же ширины.
      const x = prevExit ? prevExit.x - overlap : 0;
      const y = anchorCorr;
      placements.push({ key, sample: null, x, y, w: missingAdv, h: 0, base: 0, rot: 0, scale: 1, alpha: 1, missing: true });
      prevExit = { x: x + missingAdv, off: prevExit ? prevExit.off : 0, ok: false };
      if (i === 0) { minX = x; maxX = x + missingAdv; } else { minX = Math.min(minX, x); maxX = Math.max(maxX, x + missingAdv); }
      continue;
    }
    // Антиповтор: не берём тот же вариант, что был недавно.
    let idx = Math.floor(rng() * variants.length) % variants.length;
    if (variants.length > 1 && lastVariant[key] === idx) {
      idx = (idx + 1 + Math.floor(rng() * (variants.length - 1))) % variants.length;
    }
    lastVariant[key] = idx;
    const g = variants[idx];
    const entryOff = g.entry.y - g.base;
    const exitOff = g.exit.y - g.base;

    let x;
    let y;
    let skippedJoin = false;
    if (prevExit === null) {
      x = 0;
      y = -g.base + anchorCorr;
    } else {
      const wanted = prevExit.off - entryOff;
      // Ненадёжный якорь или слишком большая разница высот — не рисуем кривой
      // стык: ставим маленький просвет и возвращаем букву на линию.
      skippedJoin = prevExit.ok === false || g.entry.ok === false || g.exit.ok === false
        || Math.abs(wanted) > rejectMM;
      if (skippedJoin) {
        anchorCorr = lerp(anchorCorr, 0, strength);
        x = prevExit.x + skipGap - g.entry.x;
      } else {
        anchorCorr = lerp(anchorCorr, clamp(wanted, -clampMM, clampMM), strength);
        x = prevExit.x - g.entry.x - overlap;
      }
      y = -g.base + anchorCorr;
    }
    if (jitter > 0) y += (rng() * 2 - 1) * jitter;

    placements.push({
      key,
      sample: g.sample,
      x,
      y,
      w: g.w,
      h: g.h,
      base: g.base,
      rot: 0,
      scale: 1,
      alpha: 1,
      skippedJoin,
    });
    // Следующая буква ориентируется на «идеальный» выход у базовой линии,
    // а не на уже смещённую визуально позицию предыдущей.
    prevExit = { x: x + g.exit.x, off: exitOff, ok: g.exit.ok !== false };
    if (i === 0) { minX = x; maxX = x + g.w; } else { minX = Math.min(minX, x); maxX = Math.max(maxX, x + g.w); }
  }
  return { placements, minX, maxX, width: maxX - minX };
}

/** Атомы текста: слова, спец. вставки (формулы/картинки) с сентинелами. */
export function tokenizeParagraph(par) {
  const atoms = [];
  const re = /[^\s]+/g;
  let m;
  while ((m = re.exec(par)) !== null) {
    const text = m[0];
    if (text.includes(SENTINEL_START)) {
      const idx = parseInt(text.replace(/[^0-9]/g, ''), 10);
      atoms.push({ type: 'special', index: Number.isFinite(idx) ? idx : -1, raw: text });
    } else {
      atoms.push({ type: 'word', text });
    }
  }
  return atoms;
}

/**
 * Укладка документа в страницы.
 *
 * @param {string} text   текст с сентинелами специальных вставок
 * @param {object} table  таблица метрик (buildGlyphTable)
 * @param {object} st     настройки рендера
 * @param {Array} specials  [{widthMM, mode:'gap'|'font', text}]
 * @returns {{pages:Array<{lines:Array}>, missing:Set<string>, stats:object}}
 */
/** Шаг строк: не меньше реальной высоты глифов, иначе строчки налезают друг на друга. */
export function lineStepMM(table, st) {
  let maxH = 0;
  for (const arr of Object.values(table)) {
    for (const g of arr) if (g && g.h) maxH = Math.max(maxH, g.h);
  }
  return Math.max(st.lineMM || 0, maxH + 0.8, (st.sizeMM || 7) * 1.35);
}

export function layoutDocument(text, table, st, specials = []) {
  const rng = mulberry32((st.seed || 1) >>> 0);
  const pageW = st.pageW ?? 210;
  const pageH = st.pageH ?? 297;
  const contentW = pageW - st.marginLeft - st.marginRight;
  const contentH = pageH - st.marginTop - st.marginBottom;
  const ascent = st.sizeMM * 1.5;
  const descent = st.sizeMM * 0.5;
  const wordGap = st.wordMM ?? 2.5;
  const lineStep = lineStepMM(table, st);

  const missing = new Set();
  const pages = [];
  let page = { lines: [] };
  let nextBaseline = ascent;
  const stats = { words: 0, glyphs: 0, lines: 0 };
  const variantMemory = Object.create(null);

  const paragraphs = String(text).replace(/\r\n?/g, '\n').split('\n');
  let pendingIndent = false;

  const ensurePage = () => {
    if (nextBaseline + descent > contentH && (page.lines.length || nextBaseline > ascent + 0.01)) {
      pages.push(page);
      page = { lines: [] };
      nextBaseline = ascent;
      return true;
    }
    return false;
  };

  for (const parRaw of paragraphs) {
    const par = parRaw.trim();
    if (!par) {
      // Пустая строка — абзацный отступ по высоте.
      if (st.paragraphMM) nextBaseline += st.paragraphMM;
      pendingIndent = false;
      continue;
    }
    const atoms = tokenizeParagraph(par);
    if (!atoms.length) continue;
    pendingIndent = true; // красная строка — у первой строки абзаца

    // Укладка атомов в строки.
    let line = { items: [], width: 0, indent: 0, specialItems: [] };
    let cursor = 0;

    const flush = () => {
      if (!line.items.length && !line.specialItems.length) return;
      line.width = cursor;
      stats.lines++;
      // Сдвиг первой строки абзаца (красная строка).
      const indent = line.indent;
      if (indent) {
        for (const p of line.items) p.x += indent;
        for (const s of line.specialItems) s.x += indent;
        line.width += indent;
      }
      ensurePage();
      line.baselineY = nextBaseline;
      page.lines.push(line);
      nextBaseline += lineStep;
      line = { items: [], width: 0, indent: 0, specialItems: [] };
      cursor = 0;
    };

    for (let a = 0; a < atoms.length; a++) {
      const atom = atoms[a];
      const isFirst = line.items.length === 0 && line.specialItems.length === 0;
      if (isFirst && pendingIndent && st.indentMM) {
        line.indent = st.indentMM;
        pendingIndent = false;
      }

      if (atom.type === 'special') {
        const sp = specials[atom.index] || { widthMM: 6, mode: 'gap' };
        const w = sp.widthMM ?? 6;
        if (cursor + w > contentW - line.indent && !isFirst) flush();
        if (cursor > 0) cursor += wordGap;
        line.specialItems.push({
          x: cursor,
          mode: sp.mode,
          text: sp.text || '',
          widthMM: w,
        });
        cursor += w;
        continue;
      }

      // Слово: считаем ширину, при необходимости переносим целиком.
      const units = segmentWord(atom.text, table);
      for (const u of units) if (!table[u.key]) missing.add(u.key);
      const joined = joinUnits(units, table, {
        overlapMM: st.overlapMM,
        anchorStrength: st.anchorStrength,
        anchorClampMM: st.anchorClampMM,
        rejectJoinMM: st.rejectJoinMM,
        skipJoinGapMM: st.skipJoinGapMM ?? Math.min(0.8, Math.max(0.2, st.sizeMM * 0.08)),
        jitterBaselineMM: 0,
        missingAdvanceMM: st.sizeMM * 0.55,
        rng,
        lastVariant: variantMemory,
      });
      const wordW = joined.width;
      stats.words++;
      stats.glyphs += joined.placements.length;

      const needGap = cursor > 0 ? wordGap : 0;
      if (cursor + needGap + wordW > contentW - line.indent && !isFirst) flush();

      // Разброс базовой — на всё слово сразу, иначе буквы в слове «скачут».
      const wordJitter = st.jitterBaselineMM ? (rng() * 2 - 1) * st.jitterBaselineMM : 0;
      const startX = cursor + needGap - joined.minX;
      for (const p of joined.placements) {
        p.x += startX;
        // Случайные искажения — на этапе укладки, чтобы превью == экспорт.
        if (st.tiltDeg) p.rot = ((rng() * 2 - 1) * st.tiltDeg * Math.PI) / 180;
        if (st.sizeJitter) p.scale = 1 + (rng() * 2 - 1) * st.sizeJitter;
        if (st.alphaJitter) p.alpha = 1 - rng() * st.alphaJitter;
        if (wordJitter) p.y += wordJitter;
        line.items.push(p);
      }
      cursor = startX + joined.maxX;
    }
    flush();
  }

  if (page.lines.length) pages.push(page);
  if (!pages.length) pages.push({ lines: [] });

  return { pages, missing, stats };
}

/** Ширина слова в мм (для подсказок/тестов). */
export function measureWord(word, table, st) {
  const units = segmentWord(word, table);
  const j = joinUnits(units, table, {
    overlapMM: st.overlapMM,
    anchorStrength: st.anchorStrength,
    anchorClampMM: st.anchorClampMM,
    rejectJoinMM: st.rejectJoinMM,
    skipJoinGapMM: st.skipJoinGapMM,
    rng: Math.random,
  });
  return j.width;
}
