// Сериализация профиля: тесты запускаются через npm test (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newProfile, makeSample, profileToJSON, profileFromJSON } from '../../js/profile.js';

test('профиль сохраняет ppm и флаги надёжности якорей', () => {
  const p = newProfile('Тест');
  const sample = makeSample({
    mask: new Uint8Array([1, 0, 1]),
    w: 3, h: 1,
    entry: { x: 0, y: 1, ok: false },
    exit: { x: 2, y: 1, ok: true },
    baseline: 1, ppm: 4, label: 'а',
  });
  p.glyphs.а = [sample];

  const restored = profileFromJSON(profileToJSON(p));
  const s = restored.glyphs.а[0];
  assert.equal(s.ppm, 4, 'ppm потерялся — образец изменит размер после загрузки');
  assert.equal(s.entry.ok, false);
  assert.equal(s.exit.ok, true);
  assert.equal(s.mask, sample.mask);
});

test('старые профили без ok считаются надёжными', () => {
  const p = newProfile('Старый');
  p.glyphs.а = [{
    mask: '', w: 3, h: 1,
    entry: { x: 0, y: 1 }, exit: { x: 2, y: 1 }, baseline: 1, ppm: 10,
  }];
  const s = profileFromJSON(profileToJSON(p)).glyphs.а[0];
  assert.equal(s.entry.ok, true);
  assert.equal(s.exit.ok, true);
});
