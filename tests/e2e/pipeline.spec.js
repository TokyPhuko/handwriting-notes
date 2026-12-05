// Полный конвейер: синтетический «фото» шаблона (с перспективой) → воркер →
// профиль → укладка текста → предпросмотр → экспорт. Плюс скриншоты для отчёта.
import { test, expect } from '@playwright/test';

test.setTimeout(300_000);

/**
 * Собирает «фото» страницы шаблона №0: бланк + рукописные буквы
 * (системный курсив + входной/выходной штрих), затем искажает перспективой.
 * Возвращает base64 PNG.
 */
const buildSheetPhoto = async (page, { pageIndex = 0, jpeg = false } = {}) => {
  const b64 = await page.evaluate(async ({ pageIndex, jpeg }) => {
    const { makeTemplateCanvas, templatePageItems, templatePageCount } = await import('/js/template.js');
    const { cellRects, computeHomography, sampleBilinear, PX_PER_MM } = await import('/js/scan.js');

    const P = 6;
    const k = P / PX_PER_MM; // cellRects отдаёт координаты в PX_PER_MM — пересчитываем в P
    const total = templatePageCount();
    const sheet = makeTemplateCanvas(pageIndex, P, total);
    const ctx = sheet.getContext('2d');
    const items = templatePageItems(pageIndex);
    const rawRects = cellRects(pageIndex, items.length);
    const rects = rawRects.map((r) => ({
      x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k, baselineY: r.baselineY * k,
    }));
    let a = 12345 + pageIndex * 777;
    const rnd = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    for (let i = 0; i < items.length; i++) {
      const label = items[i].label;
      if (label.length > 1) continue; // пары в этом тесте не пишем
      const r = rects[i];
      const baseY = r.baselineY + (rnd() * 2 - 1) * 0.8 * P;
      ctx.save();
      ctx.strokeStyle = '#191919';
      ctx.fillStyle = '#191919';
      ctx.lineWidth = 1.6 * P;
      ctx.lineCap = 'round';
      ctx.font = `italic ${7 * P}px "Liberation Serif", serif`;
      ctx.textBaseline = 'alphabetic';
      const w = ctx.measureText(label).width;
      const x0 = r.x + (r.w - w) / 2 + (rnd() * 2 - 1) * 0.8 * P;
      // входной штрих (самый левый — у базовой линии)
      ctx.beginPath();
      ctx.moveTo(r.x + 0.9 * P, baseY + 0.2 * P);
      ctx.lineTo(x0 + w * 0.1, baseY + 0.2 * P);
      ctx.stroke();
      ctx.fillText(label, x0, baseY);
      // выходной штрих
      ctx.beginPath();
      ctx.moveTo(x0 + w * 0.88, baseY + 0.2 * P);
      ctx.lineTo(r.x + r.w - 0.9 * P, baseY + 0.2 * P);
      ctx.stroke();
      ctx.restore();
    }

    // Перспектива: лист «снят под углом».
    const photoW = Math.round(sheet.width * 1.06);
    const photoH = Math.round(sheet.height * 1.06);
    const quad = [
      { x: photoW * 0.05, y: photoH * 0.045 },
      { x: photoW * 0.96, y: photoH * 0.02 },
      { x: photoW * 0.985, y: photoH * 0.975 },
      { x: photoW * 0.02, y: photoH * 0.985 },
    ];
    const src = ctx.getImageData(0, 0, sheet.width, sheet.height);
    const H = computeHomography(quad, [
      { x: 0, y: 0 }, { x: sheet.width - 1, y: 0 },
      { x: sheet.width - 1, y: sheet.height - 1 }, { x: 0, y: sheet.height - 1 },
    ]);
    const gray = new Uint8Array(sheet.width * sheet.height);
    for (let i = 0; i < gray.length; i++) {
      const p = i * 4;
      gray[i] = (src.data[p] * 299 + src.data[p + 1] * 587 + src.data[p + 2] * 114) / 1000;
    }
    const out = new Uint8ClampedArray(photoW * photoH * 4);
    let seed = 987654321;
    const noise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed % 17) - 8; // ±8 — лёгкий шум «фото»
    };
    for (let y = 0; y < photoH; y++) {
      for (let x = 0; x < photoW; x++) {
        const wx = (H[0] * x + H[1] * y + H[2]) / (H[6] * x + H[7] * y + 1);
        const wy = (H[3] * x + H[4] * y + H[5]) / (H[6] * x + H[7] * y + 1);
        let v = Math.round(sampleBilinear(gray, sheet.width, sheet.height, wx, wy)) + noise();
        if (v < 0) v = 0; if (v > 255) v = 255;
        const p = (y * photoW + x) * 4;
        out[p] = v; out[p + 1] = v; out[p + 2] = v; out[p + 3] = 255;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = photoW; canvas.height = photoH;
    canvas.getContext('2d').putImageData(new ImageData(out, photoW, photoH), 0, 0);
    const blob = await new Promise((res) =>
      canvas.toBlob(res, jpeg ? 'image/jpeg' : 'image/png', jpeg ? 0.95 : undefined));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { pageIndex, jpeg });
  return Buffer.from(b64, 'base64');
};

test('нарезка ячеек с наклонённого фото, профиль, перенос строк, скриншоты', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto('/index.html');
  await page.waitForFunction(() => document.querySelector('#statusbar')?.textContent.includes('план'));
  const cellsPage0 = await page.evaluate(async () =>
    (await import('/js/template.js')).templatePageItems(0).length);

  // --- Шаг 1: загружаем «фото» листа 1 через настоящий input ---
  const photo1 = await buildSheetPhoto(page, { pageIndex: 0 });
  await page.setInputFiles('#scan-files', { name: 'list1.png', mimeType: 'image/png', buffer: photo1 });
  await expect(page.locator('#scan-status')).toContainText('распознано', { timeout: 60_000 });

  const status1 = await page.locator('#scan-status').textContent();
  expect(status1, status1).toMatch(/распознано (\d+) из (\d+)/);
  const filled1 = Number(/распознано (\d+)/.exec(status1)[1]);
  const total1 = Number(/из (\d+)/.exec(status1)[1]);
  expect(total1).toBe(cellsPage0); // все ячейки страницы 1
  expect(filled1).toBeGreaterThan(cellsPage0 * 0.85);
  expect(status1).not.toContain('Ошибка');

  // --- Шаг 2: лист 2 (прописные, цифры уже на листе 1 не задеты) ---
  const photo2 = await buildSheetPhoto(page, { pageIndex: 1 });
  await page.setInputFiles('#scan-files', { name: 'list2.png', mimeType: 'image/png', buffer: photo2 });
  await expect(page.locator('#scan-status')).toContainText('Страница 2', { timeout: 60_000 });

  // --- Шаг 3: профиль собран ---
  await expect(page.locator('#profile-info')).toContainText('Символов:');
  const info = await page.locator('#profile-info').textContent();
  const chars = Number(/Символов: (\d+)/.exec(info)[1]);
  expect(chars, `собрано символов: ${info}`).toBeGreaterThan(70);
  expect(info).toContain('Высота строчных');

  // --- Шаг 3b: сохранение в IndexedDB и перезагрузка страницы ---
  await page.click('.tab[data-tab="profile"]');
  await page.click('#btn-profile-save');
  await expect(page.locator('#db-profiles option')).not.toHaveCount(0);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#statusbar')?.textContent.includes('план'));
  await expect.poll(async () => {
    const t = (await page.locator('#profile-info').textContent()) || '';
    const m = /Символов: (\d+)/.exec(t);
    return m ? Number(m[1]) : 0;
  }, { timeout: 30_000 }).toBeGreaterThan(70);

  // Экран проверки: сетка заполнена.
  await expect(page.locator('#sample-grid .sample-cell')).toHaveCount(cellsPage0);
  await expect(page.locator('#review-badge')).toContainText('пустых');

  // --- Шаг 4: тестовая фраза ---
  await page.click('.tab[data-tab="export"]');
  await page.click('#btn-test-phrase');
  await page.waitForTimeout(400);
  await expect(page.locator('#pages .page')).toHaveCount(1);

  // --- Шаг 5: длинный текст → перенос строк без дефисов ---
  await page.click('.tab[data-tab="text"]');
  const longText = Array.from({ length: 16 }, (_, i) =>
    `Абзац ${i}: съешь ещё этих мягких французских булок, да выпей чаю и не забудь про воду.`).join('\n\n');
  await page.fill('#note-text', longText);
  await page.waitForTimeout(700);
  const longInfo = await page.locator('#export-info').textContent();
  const lines = Number(/строк: (\d+)/.exec(longInfo)?.[1] || 0);
  const pages = Number(/Страниц: (\d+)/.exec(longInfo)?.[1] || 0);
  expect(lines).toBeGreaterThan(8);
  expect(pages).toBeGreaterThanOrEqual(1);
  // Каждая строка — целые слова (дефисов для переноса мы не ставим).
  expect(longInfo).not.toContain('—-');

  // --- Скриншоты для отчёта ---
  await page.fill('#note-text', 'Съешь ещё этих мягких французских булок, да выпей чаю');
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'docs/screenshots/01-app-preview.png' });
  await page.locator('#pages .page').first().screenshot({ path: 'docs/screenshots/02-page-test-phrase.png' });

  // Экран проверки ячеек.
  await page.click('.tab[data-tab="profile"]');
  await page.screenshot({ path: 'docs/screenshots/03-review-grid.png' });

  // --- Шаг 6: экспорт PDF (300 dpi) ---
  await page.click('.tab[data-tab="export"]');
  const pdfPromise = page.waitForEvent('download', { timeout: 120_000 });
  await page.click('#btn-export-pdf');
  const download = await pdfPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const pdf = Buffer.concat(chunks);
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(50_000);

  expect(errors, `Ошибки консоли:\n${errors.join('\n')}`).toEqual([]);
});
