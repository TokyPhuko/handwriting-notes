// Экран проверки ячеек и редактор кадрирования (варианты A и B).
// Лицензия: MIT.

import { el, clamp } from './util.js';

/**
 * Сетка вырезанных образцов.
 * @param {HTMLElement} container
 * @param {Array} samples   результат распознавания (см. scan.worker)
 * @param {{onEdit:Function}} handlers
 */
export function renderSampleGrid(container, samples, handlers = {}) {
  container.textContent = '';
  samples.forEach((s, i) => {
    const cell = el('button', {
      class: 'sample-cell' + (s.empty ? ' empty' : ''),
      type: 'button',
      title: s.empty ? `${s.label} — пусто` : `${s.label} — нажмите для перекадровки`,
      onclick: () => handlers.onEdit && handlers.onEdit(i, s),
    });
    if (!s.empty) cell.append(previewImage(s));
    else cell.append(el('span', { text: '—', style: { height: '40px', display: 'block', lineHeight: '40px' } }));
    cell.append(el('span', { class: 'lbl', text: s.label }));
    if (!s.empty) cell.append(el('span', { class: 'cnt', text: '✓' }));
    container.append(cell);
  });
}

function previewImage(sample) {
  const c = document.createElement('canvas');
  const k = Math.min(1, 46 / Math.max(sample.w, sample.h));
  c.width = Math.max(1, Math.round(sample.w * k));
  c.height = Math.max(1, Math.round(sample.h * k));
  const ctx = c.getContext('2d');
  const img = new ImageData(sample.w, sample.h);
  for (let i = 0, p = 0; i < sample.w * sample.h; i++, p += 4) {
    img.data[p + 3] = sample.mask[i] ? 255 : 0;
    img.data[p] = 30; img.data[p + 1] = 40; img.data[p + 2] = 60;
  }
  const tmp = document.createElement('canvas');
  tmp.width = sample.w; tmp.height = sample.h;
  tmp.getContext('2d').putImageData(img, 0, 0);
  ctx.drawImage(tmp, 0, 0, c.width, c.height);
  return c;
}

/**
 * Модальное окно перекадровки ячейки.
 * open({gray, grayW, grayH, scale, rect, baselinePct, title, onPreview, onSave, onEmpty})
 * rect — в координатах канонического изображения, gray — превью с factor `scale`.
 */
export function createCropModal(roots) {
  const { modal, canvas, result, titleEl, baseSlider, btnSave, btnEmpty, btnClose } = roots;
  const ctx = canvas.getContext('2d');
  const rctx = result.getContext('2d');
  let state = null;
  let dragging = null;

  function setModal(s) {
    state = s;
    if (!s) { modal.classList.add('hidden'); return; }
    modal.classList.remove('hidden');
    titleEl.textContent = s.title || 'Перекадрировать ячейку';
    baseSlider.value = String(Math.round(s.baselinePct * 100));
    layout();
    draw();
    updatePreview();
  }

  function layout() {
    if (!state) return;
    const maxW = Math.min(720, modal.clientWidth - 320);
    const ratio = state.grayH / state.grayW;
    canvas.width = Math.max(320, Math.round(maxW));
    canvas.height = Math.round(canvas.width * ratio);
  }

  function toCanvas(pt) { // канонические → канвас
    return { x: pt.x / state.scale, y: pt.y / state.scale };
  }
  function toCanon(pt) {
    return { x: pt.x * state.scale, y: pt.y * state.scale };
  }
  function eventPoint(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (canvas.width / r.width);
    const y = (e.clientY - r.top) * (canvas.height / r.height);
    return toCanon({ x, y });
  }

  function draw() {
    if (!state) return;
    const img = new ImageData(state.grayW, state.grayH);
    for (let i = 0, p = 0; i < state.grayW * state.grayH; i++, p += 4) {
      const v = state.gray[i];
      img.data[p] = v; img.data[p + 1] = v; img.data[p + 2] = v; img.data[p + 3] = 255;
    }
    const tmp = document.createElement('canvas');
    tmp.width = state.grayW; tmp.height = state.grayH;
    tmp.getContext('2d').putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);

    const r = state.rect;
    const c = toCanvas(r);
    const sc = canvas.width / state.grayW;
    ctx.save();
    ctx.strokeStyle = '#e5484d';
    ctx.lineWidth = 2;
    ctx.strokeRect(c.x * sc, c.y * sc, r.w / state.scale * sc, r.h / state.scale * sc);
    // Базовая линия.
    const by = (c.y + r.h * state.baselinePct) * sc;
    ctx.strokeStyle = '#2f6fdd';
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(c.x * sc, by);
    ctx.lineTo((c.x + r.w / state.scale) * sc, by);
    ctx.stroke();
    ctx.restore();
  }

  let previewToken = 0;
  function updatePreview() {
    if (!state) return;
    const token = ++previewToken;
    Promise.resolve(state.onPreview && state.onPreview(state.rect, state.baselinePct)).then((img) => {
      if (!img || token !== previewToken) return;
      rctx.clearRect(0, 0, result.width, result.height);
      const w = img.w || img.width;
      const h = img.h || img.height;
      result.width = w * 3;
      result.height = h * 3;
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      const tctx = tmp.getContext('2d');
      const data = new ImageData(w, h);
      const mask = img.mask || null;
      for (let i = 0, p = 0; i < w * h; i++, p += 4) {
        if (mask) {
          if (mask[i]) { data.data[p] = 25; data.data[p + 1] = 35; data.data[p + 2] = 60; data.data[p + 3] = 255; }
        } else {
          const v = img.gray ? img.gray[i] : 255;
          data.data[p] = v; data.data[p + 1] = v; data.data[p + 2] = v; data.data[p + 3] = 255;
        }
      }
      tctx.putImageData(data, 0, 0);
      rctx.imageSmoothingEnabled = false;
      rctx.drawImage(tmp, 0, 0, result.width, result.height);
    }).catch(() => {});
  }

  // --- указатель ---
  canvas.addEventListener('pointerdown', (e) => {
    if (!state) return;
    canvas.setPointerCapture(e.pointerId);
    const p = eventPoint(e);
    const r = state.rect;
    const inside = p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    dragging = inside
      ? { mode: 'move', ox: p.x - r.x, oy: p.y - r.y, start: p, rect: { ...r } }
      : { mode: 'new', start: p, rect: { ...r } };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging || !state) return;
    const p = eventPoint(e);
    if (dragging.mode === 'move') {
      state.rect = { ...state.rect, x: p.x - dragging.ox, y: p.y - dragging.oy };
    } else {
      const x = Math.min(dragging.start.x, p.x);
      const y = Math.min(dragging.start.y, p.y);
      const w = Math.abs(p.x - dragging.start.x);
      const h = Math.abs(p.y - dragging.start.y);
      if (w < 8 || h < 8) return;
      state.rect = { x, y, w, h };
    }
    draw();
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = null;
    draw();
    updatePreview();
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  baseSlider.addEventListener('input', () => {
    if (!state) return;
    state.baselinePct = clamp(Number(baseSlider.value) / 100, 0.3, 0.99);
    draw();
    updatePreview();
  });

  btnSave.addEventListener('click', () => {
    if (state && state.onSave) state.onSave(state.rect, state.baselinePct);
    setModal(null);
  });
  btnEmpty.addEventListener('click', () => {
    if (state && state.onEmpty) state.onEmpty();
    setModal(null);
  });
  btnClose.addEventListener('click', () => setModal(null));
  modal.addEventListener('click', (e) => { if (e.target === modal) setModal(null); });
  document.addEventListener('keydown', (e) => {
    if (modal.classList.contains('hidden')) return;
    if (e.key === 'Escape') setModal(null);
    if (e.key === 'Enter') { btnSave.click(); }
  });
  window.addEventListener('resize', () => { if (state) { layout(); draw(); } });

  return { open: setModal, isOpen: () => !modal.classList.contains('hidden') };
}
