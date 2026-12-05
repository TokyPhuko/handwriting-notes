// Тесты укладки/переноса строк. Запуск: npm test (node --test tests/node/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGlyphTable, layoutDocument, joinUnits, segmentWord } from '../../js/layout.js';
import { ALL_CHARS } from '../../js/charset.js';
import { buildTemplatePlan } from '../../js/template.js';

function makeProfile() {
  const glyphs = {};
  for (const ch of ALL_CHARS.concat(' ')) {
    glyphs[ch] = [{
      mask: new Uint8Array(0), w: ch === ' ' ? 2 : 5, h: 7,
      entry: { x: 0.8, y: 6.5 }, exit: { x: ch === ' ' ? 1.8 : 4.5, y: 6.5 },
      baseline: 7, ppm: 10,
    }];
  }
  // Пары из шаблона — отдельные глифы, набираются целиком.
  glyphs['ст'] = [{
    mask: new Uint8Array(0), w: 9, h: 7,
    entry: { x: 0.8, y: 6.5 }, exit: { x: 9, y: 6.5 }, baseline: 7, ppm: 10,
  }];
  return { glyphs, xHeightMM: 7, cell: { pxPerMM: 10 } };
}

const settings = {
  sizeMM: 7, lineMM: 9, wordMM: 2.5, overlapMM: 0.7,
  anchorStrength: 0.6, anchorClampMM: 2, rejectJoinMM: 0.8, skipJoinGapMM: 0.5,
  jitterBaselineMM: 0.2,
  tiltDeg: 0.5, sizeJitter: 0.02, alphaJitter: 0.05, seed: 42,
  marginLeft: 20, marginRight: 20, marginTop: 18, marginBottom: 18,
  indentMM: 10, paragraphMM: 0,
};

test('шаблон покрывает весь набор: кириллица, латиница, цифры, математика', () => {
  const keys = new Set(buildTemplatePlan().flat().map((it) => it.key));
  for (const ch of ALL_CHARS) assert.ok(keys.has(ch), `в шаблоне нет символа ${JSON.stringify(ch)}`);
  for (const ch of ['√', '∞', '≤', 'z', 'Q', 'ё']) assert.ok(keys.has(ch));
  for (const p of ['ст', 'но', 'то']) assert.ok(keys.has(p), `в шаблоне нет пары ${p}`);
});

test('длинный текст переносится по словам, без дефисов и выхода за поля', () => {
  const table = buildGlyphTable(makeProfile(), settings.sizeMM);
  const words = Array.from({ length: 90 }, () => 'мягких французских булок');
  const text = words.join(' ');
  const res = layoutDocument(text, table, settings);
  const lines = res.pages.flatMap((p) => p.lines);
  assert.ok(lines.length > 5, `получилось строк: ${lines.length}`);
  assert.equal(res.stats.words, 270);
  const contentW = 210 - settings.marginLeft - settings.marginRight;
  for (const line of lines) {
    assert.ok(line.width <= contentW + 0.01, `строка вышла за поле: ${line.width} > ${contentW}`);
  }
  // Дефис для переноса не добавляется: все знаки '—'/' - ' приходят только из текста.
  assert.equal(res.stats.glyphs, Array.from(text.replace(/ /g, '')).length);
  assert.equal(res.missing.size, 0);
});

test('одинаковое зерно даёт одинаковую укладку (превью == экспорт)', () => {
  const table = buildGlyphTable(makeProfile(), settings.sizeMM);
  const text = 'Съешь ещё этих мягких французских булок, да выпей чаю';
  const a = layoutDocument(text, table, settings);
  const b = layoutDocument(text, table, settings);
  assert.deepEqual(
    a.pages[0].lines.map((l) => l.items.map((p) => [p.key, p.x, p.y, p.rot, p.scale, p.alpha])),
    b.pages[0].lines.map((l) => l.items.map((p) => [p.key, p.x, p.y, p.rot, p.scale, p.alpha])),
  );
});

test('абзацы и красная строка', () => {
  const table = buildGlyphTable(makeProfile(), settings.sizeMM);
  const res = layoutDocument('Первый абзац.\n\nВторой абзац.', table, settings);
  const lines = res.pages[0].lines;
  assert.equal(lines.length, 2);
  assert.ok(lines[0].indent > 0);
  assert.ok(lines[1].indent > 0);
});

test('пары из шаблона набираются целиком и склеиваются по якорям', () => {
  const table = buildGlyphTable(makeProfile(), settings.sizeMM);
  const units = segmentWord('ст', table);
  assert.deepEqual(units.map((u) => u.key), ['ст']);
  // Одиночные буквы склеиваются: x следующей = выход предыдущей - вход - наложение.
  const raw = {
    с: [{ w: 5, h: 7, base: 7, entry: { x: 0.8, y: 6.5 }, exit: { x: 4.5, y: 6.5 } }],
    т: [{ w: 5, h: 7, base: 7, entry: { x: 0.8, y: 6.5 }, exit: { x: 4.5, y: 6.5 } }],
  };
  const joined = joinUnits(segmentWord('ст', raw), raw, { overlapMM: 0.7, rng: () => 0.5 });
  assert.equal(joined.placements[1].x.toFixed(3), (4.5 - 0.8 - 0.7).toFixed(3));
});

function noisyGlyph(entryOff, exitOff, w = 6, ok = true) {
  return {
    mask: new Uint8Array(0), w, h: 9,
    entry: { x: 0.7, y: 7 + entryOff, ok },
    exit: { x: w - 0.7, y: 7 + exitOff, ok },
    base: 7, baseline: 7, ppm: 1,
  };
}

test('шум в вариантах символа не раскачивает базовую линию', () => {
  const profile = {
    xHeightMM: 7,
    cell: { pxPerMM: 1 },
    glyphs: {
      а: [noisyGlyph(-1.1, 0.9), noisyGlyph(0.8, -0.7), noisyGlyph(0.1, 0.2)],
      н: [noisyGlyph(-0.9, 1.0), noisyGlyph(0.7, -0.8), noisyGlyph(0.2, 0.1)],
    },
  };
  const table = buildGlyphTable(profile, 7);
  for (const k of ['а', 'н']) {
    const offs = table[k].map((g) => g.entry.y - g.base);
    assert.ok(Math.max(...offs) - Math.min(...offs) < 1e-9, `${k}: якоря вариантов не нормализованы`);
  }
  const units = Array.from({ length: 24 }, (_, i) => ({ key: i % 2 ? 'н' : 'а' }));
  const { placements } = joinUnits(units, table, {
    overlapMM: 0.4, anchorStrength: 0.5, anchorClampMM: 0.6, rng: () => 0.5,
  });
  const dev = placements.map((p) => p.y + p.base);
  assert.ok(Math.max(...dev.map(Math.abs)) < 0.5, `базовая уходит от линии: ${dev.join(', ')}`);
});

test('поправка стыка не накапливается от буквы к букве', () => {
  const table = { а: [noisyGlyph(0, 0.5)], н: [noisyGlyph(0, 0.5)] };
  const units = Array.from({ length: 24 }, () => ({ key: 'а' }));
  const { placements } = joinUnits(units, table, {
    overlapMM: 0.4, anchorStrength: 0.5, anchorClampMM: 0.6, rng: () => 0.5,
  });
  const dev = placements.map((p) => p.y + p.base);
  const span = Math.max(...dev) - Math.min(...dev);
  assert.ok(span < 0.55, `поправка накапливается: разброс ${span.toFixed(3)} мм`);
  assert.ok(Math.abs(dev.at(-1)) < 0.55, `последняя буква ушла на ${dev.at(-1).toFixed(3)} мм`);
});

test('кривой или ненадёжный стык пропускается: просвет вместо наложения', () => {
  const opts = {
    overlapMM: 0.4, anchorStrength: 0.5, anchorClampMM: 0.6,
    rejectJoinMM: 0.8, skipJoinGapMM: 0.5, rng: () => 0.5,
  };
  // Выход первой буквы на 1.4 мм выше входа второй — стык кривой.
  const bad = joinUnits(segmentWord('ан', {
    а: [noisyGlyph(0, 1.4)], н: [noisyGlyph(0, 0)],
  }), { а: [noisyGlyph(0, 1.4)], н: [noisyGlyph(0, 0)] }, opts);
  assert.equal(bad.placements[1].skippedJoin, true);
  // Вместо наложения 0.4 мм — просвет 0.5 мм.
  assert.ok(Math.abs(bad.placements[1].x - 5.1) < 1e-6, `x=${bad.placements[1].x}`);
  assert.ok(Math.abs(bad.placements[1].y + bad.placements[1].base) < 0.3);

  // Ненадёжный якорь тоже отключает склейку.
  const weak = joinUnits(segmentWord('ан', {
    а: [noisyGlyph(0, 0, 6, false)], н: [noisyGlyph(0, 0)],
  }), { а: [noisyGlyph(0, 0, 6, false)], н: [noisyGlyph(0, 0)] }, opts);
  assert.equal(weak.placements[1].skippedJoin, true);
});

test('шаблон заканчивается чистым белым листом', () => {
  const pages = buildTemplatePlan();
  assert.ok(pages.length >= 4);
  assert.equal(pages.at(-1).length, 0);
  assert.ok(pages.slice(0, -1).every((p) => p.length > 0));
});
