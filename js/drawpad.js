// Вариант C: рисование букв прямо в браузере (мышь, перо, палец).
// Лицензия: MIT.

import { computeAnchors } from './scan.js';

const MM_WIDTH = 90; // условная ширина области рисования в мм

export function createDrawPad(canvas) {
  const paths = [];
  let current = null;
  let dpr = 1;
  let guideY = 0;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(200, Math.round(rect.width * dpr));
    canvas.height = Math.max(120, Math.round(rect.height * dpr));
    guideY = Math.round(canvas.height * 0.72);
    redraw();
  }

  function redraw() {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Базовая линия (серая, как в шаблоне).
    ctx.strokeStyle = '#cfcfcf';
    ctx.lineWidth = Math.max(1, 0.15 * dpr * 4);
    ctx.beginPath();
    ctx.moveTo(0, guideY);
    ctx.lineTo(canvas.width, guideY);
    ctx.stroke();
    // Все линии.
    ctx.strokeStyle = '#111';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const path of paths) stroke(path);
    if (current) stroke(current);
  }

  function stroke(path) {
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = (path.w || 6) * dpr;
    ctx.beginPath();
    ctx.moveTo(path.pts[0].x, path.pts[0].y);
    for (let i = 1; i < path.pts.length; i++) ctx.lineTo(path.pts[i].x, path.pts[i].y);
    if (path.pts.length === 1) ctx.lineTo(path.pts[0].x + 0.1, path.pts[0].y);
    ctx.stroke();
  }

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (canvas.width / r.width), y: (e.clientY - r.top) * (canvas.height / r.height) };
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    current = { pts: [pos(e)], w: Number(canvas.dataset.penWidth || 6) };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    const p = pos(e);
    const last = current.pts[current.pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1.5) return;
    current.pts.push(p);
    redraw();
  });
  const finish = () => {
    if (!current) return;
    if (current.pts.length) paths.push(current);
    current = null;
    redraw();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('pointerleave', finish);

  const observer = new ResizeObserver(() => resize());
  observer.observe(canvas);
  resize();

  return {
    clear() { paths.length = 0; redraw(); },
    setPenWidth(v) { canvas.dataset.penWidth = String(v); },
    resize,
    /** Образец из нарисованного: маска + якоря + базовая линия. */
    extract() {
      if (!paths.length && !current) return null;
      const ctx = canvas.getContext('2d');
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // Пиксель считается чернилой, если он тёмный (лайна рисуется чёрной).
      let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
      const on = (i) => data[i * 4 + 3] > 60 && data[i * 4] < 200;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (on(y * canvas.width + x)) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return null;
      const pad = 3;
      const cx0 = Math.max(0, minX - pad);
      const cy0 = Math.max(0, minY - pad);
      const cx1 = Math.min(canvas.width, maxX + 1 + pad);
      const cy1 = Math.min(canvas.height, maxY + 1 + pad);
      const w = cx1 - cx0;
      const h = cy1 - cy0;
      const mask = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          mask[y * w + x] = on((cy0 + y) * canvas.width + (cx0 + x)) ? 1 : 0;
        }
      }
      const anchors = computeAnchors(mask, w, h, guideY - cy0);
      return { mask, w, h, pxPerMM: canvas.width / MM_WIDTH, ...anchors };
    },
  };
}
