// Рендер страницы конспекта на canvas (превью и экспорт).
// Лицензия: MIT.

import { SHEET } from './scan.js';
import { tintedSampleCanvas, profilePpm } from './profile.js';

const FALLBACK_FONT = "'Liberation Serif', 'DejaVu Serif', serif";

/** Фон листа: белый / линейка / клетка 5 мм + красная линия полей. */
export function paintBackground(ctx, st, P) {
  const W = SHEET.w * P;
  const H = SHEET.h * P;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  if (st.background === 'ruled') {
    ctx.strokeStyle = st.ruledColor || '#c9d6e8';
    ctx.lineWidth = Math.max(0.6, 0.12 * P);
    const first = (st.marginTop + st.sizeMM * 1.5) * P;
    const step = (st.__lineStep ?? Math.max(st.lineMM, st.sizeMM * 1.35)) * P;
    ctx.beginPath();
    for (let y = first; y <= H - st.marginBottom * P; y += step) {
      ctx.moveTo(st.marginLeft * P * 0.6, Math.round(y) + 0.5);
      ctx.lineTo(W - st.marginRight * P * 0.5, Math.round(y) + 0.5);
    }
    ctx.stroke();
  } else if (st.background === 'grid') {
    ctx.strokeStyle = st.ruledColor || '#cfe0ee';
    ctx.lineWidth = Math.max(0.5, 0.1 * P);
    const g = (st.gridMM || 5) * P;
    ctx.beginPath();
    for (let x = 0; x <= W; x += g) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, H); }
    for (let y = 0; y <= H; y += g) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W, Math.round(y) + 0.5); }
    ctx.stroke();
  }

  if (st.redMargin) {
    ctx.strokeStyle = st.redMarginColor || '#e07a7a';
    ctx.lineWidth = Math.max(0.8, 0.15 * P);
    const x = Math.round(st.redMarginMM * P) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
}

/**
 * Рисует страницу конспекта.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{lines:Array}} page   страница из layoutDocument
 * @param {object} st            настройки
 * @param {object} opts          {pxPerMM, showPlaceholders, thicknessRadius}
 */
export function paintPage(ctx, page, st, opts = {}) {
  const P = opts.pxPerMM ?? 4;
  paintBackground(ctx, st, P);
  const radius = opts.thicknessRadius ?? st.__radius ?? 0;

  for (const line of page.lines) {
    const baselineY = (st.marginTop + line.baselineY) * P;

    for (const item of line.items) {
      if (!item.sample || item.missing) continue;
      const img = tintedSampleCanvas(item.sample, st.ink, radius);
      const x = (st.marginLeft + item.x) * P;
      const y = baselineY + item.y * P;
      const w = item.w * P;
      const h = item.h * P;
      if (w <= 0 || h <= 0) continue;
      ctx.save();
      ctx.globalAlpha = item.alpha ?? 1;
      ctx.translate(x + w / 2, y + item.base * P);
      if (item.rot) ctx.rotate(item.rot);
      if (item.scale && item.scale !== 1) ctx.scale(item.scale, item.scale);
      ctx.drawImage(img, -w / 2, -item.base * P, w, h);
      ctx.restore();
    }

    for (const sp of line.specialItems) {
      const x = (st.marginLeft + sp.x) * P;
      const w = sp.widthMM * P;
      if (sp.mode === 'font') {
        ctx.save();
        ctx.fillStyle = st.ink;
        ctx.font = `${(st.sizeMM * 1.35) * P}px ${FALLBACK_FONT}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(sp.text, x, baselineY);
        ctx.restore();
      } else if (opts.showPlaceholders) {
        ctx.save();
        ctx.strokeStyle = '#d0a0a0';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.strokeRect(x, baselineY - st.sizeMM * 1.4 * P, w, st.sizeMM * 1.8 * P);
        ctx.restore();
      }
    }
  }
}

/** Создать canvas и отрисовать страницу. */
export function renderPageCanvas(page, st, pxPerMM, opts = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(SHEET.w * pxPerMM);
  canvas.height = Math.round(SHEET.h * pxPerMM);
  const ctx = canvas.getContext('2d', { alpha: false });
  paintPage(ctx, page, st, { pxPerMM, ...opts });
  return canvas;
}

/** Радиус морфологии в пикселях профиля (утолщение/истончение чернил). */
export function thicknessRadiusMM(thicknessMM, profile) {
  return Math.round((thicknessMM || 0) * profilePpm(profile));
}
