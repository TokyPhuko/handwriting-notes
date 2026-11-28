// Быстрая проверка: приложение открывается без ошибок консоли, вкладки и настройки живые.
import { test, expect } from '@playwright/test';

test('страница открывается без ошибок, вкладки переключаются, настройки живые', async ({ page }) => {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.goto('/index.html');
  await expect(page.locator('h1')).toContainText('Рукописные конспекты');
  await expect(page.locator('#statusbar')).toContainText('Шаблон');

  // Предпросмотр без профиля показывает подсказку.
  await expect(page.locator('.page.empty-note')).toBeVisible();

  // Вкладки.
  await page.click('.tab[data-tab="settings"]');
  await expect(page.locator('#panel-settings')).toBeVisible();
  await page.click('.tab[data-tab="text"]');
  await expect(page.locator('#panel-text')).toBeVisible();

  // Печатаем текст — статистика обновляется.
  await page.fill('#note-text', 'Привет, мир! Это тестовый конспект.');
  await page.waitForTimeout(400);
  await expect(page.locator('#export-info')).toContainText('Страниц');

  await page.click('.tab[data-tab="export"]');
  await expect(page.locator('#export-info')).toContainText('Знаков почерком');

  expect(errors, `Ошибки консоли: ${errors.join('\n')}`).toEqual([]);
});
