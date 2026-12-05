// Главный модуль: состояние, обработчики UI, пересчёт и предпросмотр.
// Лицензия: MIT.

import { $, $$, el, debounce, downloadBlob, downloadBytes, formatDate, clamp } from './util.js';
import { ALL_CHARS, LOWER, UPPER, DIGITS, PUNCT, LATIN_LOWER, LATIN_UPPER, MATH, PAIRS2, XHEIGHT_CHARS, CHARSET_SIZE } from './charset.js';
import {
  SHEET, PX_PER_MM, toGray, binarizeAdaptive, dropSmallComponents,
  extractCell, cellRects, computeAnchors,
} from './scan.js';
import { buildTemplatePlan, templatePageCount, exportTemplatePDF, templatePageItems } from './template.js';
import {
  newProfile, addSample, makeSample, profileStats, estimateXHeightMM,
  profileFromJSON, profilePpm, sampleMask, contactSheet,
} from './profile.js';
import { processScan, recropCell, requestPreview, requestBinaryPreview } from './scanclient.js';
import { buildGlyphTable, layoutDocument, lineStepMM, SENTINEL_START, SENTINEL_END } from './layout.js';
import { renderPageCanvas, thicknessRadiusMM } from './render.js';
import { downloadPDF, downloadPNGs, EXPORT_DPI } from './exporter.js';
import { analyzeText, extractPDFText, findUnsupported } from './textinput.js';
import { createSettings, bindSettings } from './settings.js';
import { renderSampleGrid, createCropModal } from './editor.js';
import { createDrawPad } from './drawpad.js';
import { importFontFile } from './fontimport.js';
import { buildTTF } from './fontexport.js';
import {
  saveProfileToDB, listProfilesInDB, loadProfileFromDB, deleteProfileFromDB,
  downloadProfileJSON, downloadProfileZIP, loadProfileFromFile,
} from './store.js';

const TEST_PHRASE = 'Съешь ещё этих мягких французских булок, да выпей чаю';

const state = {
  profile: newProfile(),
  baseGlyphs: {},          // образцы из сохранённого/загруженного профиля
  settings: createSettings(),
  cells: new Map(),        // pageIndex -> массив ячеек воркера
  manual: [],              // образцы варианта B: {key, sample}
  drawn: [],               // образцы варианта C
  fontData: null,          // образцы варианта D
  manualSource: null,      // {data, w, h} для ручной разметки
  manualRect: null,
  text: '',
  analyzed: { text: '', specials: [], found: [] },
  layout: { pages: [], missing: new Set(), stats: {} },
  scanPreview: null,
  fontJoin: true,
  previewDPI: 4,
  showPlaceholders: true,
};

const clamp_ = clamp;
void clamp_;

/* ============================== мелкие помощники ============================== */

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 3600);
}

function setStatus(node, msg, cls = '') {
  const n = typeof node === 'string' ? $(node) : node;
  if (!n) return;
  n.textContent = msg;
  n.className = 'status' + (cls ? ' ' + cls : '');
}

function fileToImageData(file, maxDim = 2400) {
  return createImageBitmap(file).then((bmp) => {
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    bmp.close?.();
    return { data, w, h, scale: bmp.width / w };
  });
}

function makeProfileSample(s, ppm, label) {
  return makeSample({
    mask: s.mask, w: s.w, h: s.h,
    entry: s.entry, exit: s.exit, baseline: s.baseline,
    label, ppm,
  });
}

/** Копия образца без внутренних кешей canvas. */
function cleanSample(s) {
  const e = s.entry || { x: 0, y: s.baseline || 0 };
  const x = s.exit || { x: s.w || 0, y: s.baseline || 0 };
  return {
    mask: s.mask, w: s.w, h: s.h,
    entry: { x: e.x, y: e.y, ok: e.ok !== false },
    exit: { x: x.x, y: x.y, ok: x.ok !== false },
    baseline: s.baseline, ppm: s.ppm, label: s.label ?? null,
  };
}

function cleanGlyphs(glyphs) {
  const out = {};
  for (const [k, arr] of Object.entries(glyphs || {})) {
    if (Array.isArray(arr)) out[k] = arr.filter(Boolean).map(cleanSample);
  }
  return out;
}

/** Показать загруженный профиль на экране проверки ячеек. */
function hydrateReviewFromProfile() {
  state.cells.clear();
  const pools = {};
  for (const [k, arr] of Object.entries(state.profile.glyphs || {})) {
    pools[k] = (arr || []).slice();
  }
  buildTemplatePlan().forEach((items, pageIdx) => {
    const cells = items.map((item) => {
      const s = pools[item.key]?.shift();
      if (!s) return { key: item.key, label: item.label, empty: true, fromProfile: true };
      return {
        key: item.key, label: item.label,
        mask: sampleMask(s), w: s.w, h: s.h,
        entry: s.entry, exit: s.exit, baseline: s.baseline,
        empty: false, fromProfile: true,
      };
    });
    if (cells.some((c) => !c.empty)) state.cells.set(pageIdx, cells);
  });
}

/* ============================== профиль ============================== */

function rebuildProfile() {
  const p = state.profile;
  // Не теряем образцы открытого/сохранённого профиля при последующих rebuild-ах.
  p.glyphs = cleanGlyphs(state.baseGlyphs);

  // A — ячейки шаблона
  for (const cells of state.cells.values()) {
    for (const cell of cells) {
      if (!cell || cell.empty || !cell.mask) continue;
      addSample(p, cell.key, makeProfileSample(cell, PX_PER_MM, cell.key), 4);
    }
  }
  // B — ручная разметка
  for (const m of state.manual) {
    if (m.sample) addSample(p, m.key, m.sample, 4);
  }
  // C — рисование
  for (const d of state.drawn) {
    if (d.sample) addSample(p, d.key, d.sample, 4);
  }
  // D — шрифт
  if (state.fontData) {
    for (const [key, arr] of Object.entries(state.fontData.samples)) {
      for (const s of arr) addSample(p, key, makeProfileSample(s, state.fontData.pxPerMM, key), 4);
    }
    p.source = 'font';
  }

  const xh = estimateXHeightMM(p);
  if (xh) p.xHeightMM = xh;
  else if (!state.fontData && !state.drawn.length && !state.manual.length) p.xHeightMM = 7;
  p.modified = new Date().toISOString();

  state.settings.__radius = thicknessRadiusMM(state.settings.thicknessMM, p);
  updateProfileInfo();
}

function profileSummary() {
  const st = profileStats(state.profile);
  const sources = [];
  const fromProfile = Array.from(state.cells.values())
    .some((cs) => cs.some((c) => c && c.fromProfile));
  if (state.cells.size && !fromProfile) sources.push(`шаблон (${state.cells.size} л.)`);
  if (fromProfile) sources.push('сохранённый профиль');
  if (state.manual.length) sources.push(`разметка (${state.manual.length})`);
  if (state.drawn.length) sources.push(`рисование (${state.drawn.length})`);
  if (state.fontData) sources.push(`шрифт «${state.fontData.fontName}»`);
  return { st, sources };
}

function updateProfileInfo() {
  const { st, sources } = profileSummary();
  const lines = [];
  lines.push(`Символов: ${st.chars} из ${CHARSET_SIZE}, пар: ${st.pairs}, образцов: ${st.totalSamples}`);
  lines.push(`Высота строчных: ${state.profile.xHeightMM} мм, разрешение образцов: ${Math.round(profilePpm(state.profile))} px/мм`);
  if (sources.length) lines.push(`Источники: ${sources.join(', ')}`);
  if (st.missing.length) {
    lines.push(`Не хватает: ${st.missing.slice(0, 40).join(' ')}${st.missing.length > 40 ? '…' : ''}`);
  } else {
    lines.push('Все символы шаблона собраны ✓');
  }
  $('#profile-info').textContent = lines.join('\n');
  const badge = $('#review-badge');
  const emptyCells = Array.from(state.cells.values()).reduce((n, cells) => n + cells.filter((c) => !c || c.empty).length, 0);
  badge.textContent = emptyCells ? `пустых: ${emptyCells}` : state.cells.size ? 'собрано' : '';
  badge.classList.toggle('warn', emptyCells > 0);
  $('#profile-name').value = state.profile.name;
}

/* ============================== пересчёт и предпросмотр ============================== */

function effectiveSettings() {
  const st = state.settings;
  const useJoin = state.profile.source !== 'font' || state.fontJoin;
  if (useJoin) return st;
  return { ...st, anchorStrength: 0, overlapMM: Math.min(0, st.overlapMM) };
}

function recompute() {
  const st = state.settings;
  st.__radius = thicknessRadiusMM(st.thicknessMM, state.profile);
  state.analyzed = analyzeText(state.text, st);
  renderSpecialsList();
  const table = buildGlyphTable(state.profile, st.sizeMM);
  st.__lineStep = lineStepMM(table, st);
  const eff = effectiveSettings();
  const res = layoutDocument(state.analyzed.text, table, eff, state.analyzed.specials);
  state.layout = res;
  renderPreview();
  updateExportInfo(res);
  return res;
}

const scheduleRecompute = debounce(() => recompute(), 90);

function renderPreview() {
  const container = $('#pages');
  container.textContent = '';
  const { pages, missing, stats } = state.layout;
  const st = effectiveSettings();

  if (!Object.keys(buildGlyphTable(state.profile, st.sizeMM)).length) {
    container.append(el('div', {
      class: 'page empty-note',
      text: 'Профиль почерка пуст.\nНачните с варианта A: скачайте шаблон, заполните, загрузите фото. '
        + 'Или нарисуйте буквы (C) / подключите свой шрифт (D).',
    }));
    $('#preview-pages').textContent = '';
    return;
  }

  const P = state.previewDPI;
  pages.forEach((page, i) => {
    const wrap = el('div', { class: 'page' });
    const canvas = renderPageCanvas(page, st, P, { showPlaceholders: state.showPlaceholders });
    wrap.append(canvas, el('span', { class: 'page-num', text: `${i + 1} / ${pages.length}` }));
    container.append(wrap);
  });

  $('#preview-pages').textContent = `${pages.length} стр. · ${stats.glyphs} знаков`;
  const missingArr = Array.from(missing).filter((k) => k.length === 1);
  const cap = $('#preview-caption');
  if (missingArr.length) {
    cap.innerHTML = '';
    cap.append(el('span', { class: 'badge warn', text: `нет образцов: ${missingArr.slice(0, 12).join(' ')}${missingArr.length > 12 ? '…' : ''}` }));
  } else {
    cap.textContent = 'Предпросмотр A4';
  }
}

function updateExportInfo(res) {
  const stats = res.stats || {};
  const bad = findUnsupported(state.analyzed.text.replace(new RegExp(`${SENTINEL_START}\\d+${SENTINEL_END}`, 'g'), ''));
  const lines = [
    `Страниц: ${res.pages.length}, строк: ${stats.lines ?? 0}, слов: ${stats.words ?? 0}`,
    `Знаков почерком: ${stats.glyphs ?? 0}`,
    `Специальные вставки: ${state.analyzed.specials.length}`,
  ];
  if (bad.length) lines.push(`Не поддержаны символы: ${bad.join(' ')}`);
  $('#export-info').textContent = lines.join('\n');
  void $('#test-info');
}

function renderSpecialsList() {
  const box = $('#special-list');
  box.textContent = '';
  const found = state.analyzed.found || [];
  if (!found.length) {
    box.append(el('div', { class: 'hint', text: 'Формул и картинок не найдено.' }));
    return;
  }
  for (const f of found) {
    box.append(el('div', {
      class: 'special-item',
      text: `${f.kind === 'image' ? 'Рисунок' : 'Формула'}: ${f.text.slice(0, 90)}${f.text.length > 90 ? '…' : ''}`,
    }));
  }
}

/* ============================== вкладки ============================== */

function initTabs() {
  for (const btn of $$('.tab')) {
    btn.addEventListener('click', () => {
      $$('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${btn.dataset.tab}`));
    });
  }
}

/* ============================== вариант A: шаблон и фото ============================== */

async function downloadTemplate() {
  const btn = $('#btn-template-pdf');
  btn.disabled = true;
  try {
    const doc = await exportTemplatePDF();
    downloadBlob(doc.output('blob'), 'shablon-pocherca.pdf');
    toast(`Шаблон из ${templatePageCount()} страниц сохранён`);
  } catch (e) {
    toast('Ошибка: ' + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function printTemplate() {
  try {
    const doc = await exportTemplatePDF();
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank');
    if (!win) {
      downloadBlob(blob, 'shablon-pocherca.pdf');
      toast('Браузер заблокировал новую вкладку — файл скачан, откройте его и печатайте');
    } else {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (e) {
    toast('Ошибка: ' + e.message, true);
  }
}

function nextFreePageIndex() {
  for (let i = 0; i < templatePageCount(); i++) if (!state.cells.has(i)) return i;
  return state.cells.size % templatePageCount();
}

async function handleScanFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const statusNode = $('#scan-status');
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    setStatus(statusNode, `Обработка «${file.name}» (${i + 1}/${files.length})…`);
    try {
      const { data, w, h } = await fileToImageData(file);
      const pageIndex = nextFreePageIndex();
      // Не передаём буфер в воркер насовсем: он нужен ещё для ручной отметки углов.
      const res = await processScan({ rgba: data.data, width: w, height: h, pageIndex });
      if (!res.ok) {
        setStatus(statusNode, res.error || 'Не удалось распознать лист.', 'err');
        if (res.candidates && res.candidates.length) {
          await openCornerPicker({ data, w, h, pageIndex });
        }
        continue;
      }
      state.cells.set(pageIndex, res.samples);
      const empty = res.samples.filter((s) => s.empty).length;
      setStatus(statusNode,
        `Страница ${pageIndex + 1}: распознано ${res.total - empty} из ${res.total} ячеек`
        + (empty ? `, пустых: ${empty}` : '') + '.', 'ok');
      rebuildProfile();
      fillReviewPages();
      renderReviewGrid();
      if ($('#scan-show-binary').checked) await showScanPreview('binary');
      else await showScanPreview('gray');
    } catch (e) {
      setStatus(statusNode, 'Ошибка обработки: ' + (e.message || e), 'err');
    }
  }
  recompute();
  toast('Фото обработано');
  $('#review-details').open = true;
}

async function showScanPreview(kind) {
  const old = $('#scan-preview');
  if (old) old.remove();
  if (!kind || !state.cells.size) return;
  const res = kind === 'binary' ? await requestBinaryPreview(1000) : await requestPreview(1000);
  if (!res) return;
  const canvas = document.createElement('canvas');
  canvas.id = 'scan-preview';
  canvas.style.cssText = 'width:100%;border:1px solid var(--line);border-radius:8px;display:block';
  canvas.width = res.w; canvas.height = res.h;
  const ctx = canvas.getContext('2d');
  const img = new ImageData(res.w, res.h);
  for (let i = 0, p = 0; i < res.w * res.h; i++, p += 4) {
    let v = 255;
    if (kind === 'binary') v = res.mask[i] ? 20 : 255;
    else v = res.gray[i];
    img.data[p] = v; img.data[p + 1] = v; img.data[p + 2] = v; img.data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  $('#scan-status').before(canvas);
}

/* ---------- ручная отметка углов (фолбэк) ---------- */

function openCornerPicker(source) {
  const modal = $('#corner-modal');
  const canvas = $('#corner-canvas');
  const ctx = canvas.getContext('2d');
  const marks = [];
  const scale = Math.min(1, 900 / source.w, 700 / source.h);
  canvas.width = Math.round(source.w * scale);
  canvas.height = Math.round(source.h * scale);

  return new Promise((resolve) => {
    const draw = () => {
      const tmp = document.createElement('canvas');
      tmp.width = source.w; tmp.height = source.h;
      tmp.getContext('2d').putImageData(source.data, 0, 0);
      ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#e5484d';
      ctx.lineWidth = 3;
      const names = ['1', '2', '3', '4'];
      marks.forEach((m, i) => {
        ctx.beginPath();
        ctx.arc(m.x, m.y, 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#e5484d';
        ctx.font = '16px sans-serif';
        ctx.fillText(names[i], m.x + 12, m.y - 8);
      });
      if (marks.length === 4) {
        ctx.beginPath();
        ctx.moveTo(marks[0].x, marks[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(marks[i].x, marks[i].y);
        ctx.closePath();
        ctx.stroke();
      }
      setStatus('#corner-marks', `Отмечено углов: ${marks.length} из 4`);
    };
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) * (canvas.width / r.width) / scale,
        y: (e.clientY - r.top) * (canvas.height / r.height) / scale,
      };
    };
    const onClick = (e) => {
      if (marks.length >= 4) return;
      marks.push(pos(e));
      draw();
    };
    const close = (apply) => {
      modal.classList.add('hidden');
      canvas.removeEventListener('click', onClick);
      $('#corner-ok').onclick = null;
      $('#corner-cancel').onclick = null;
      $('#corner-close').onclick = null;
      if (apply && marks.length === 4) {
        resolve(marks);
      } else {
        resolve(null);
      }
    };
    canvas.addEventListener('click', onClick);
    $('#corner-ok').onclick = () => close(true);
    $('#corner-cancel').onclick = () => close(false);
    $('#corner-close').onclick = () => close(false);
    modal.classList.remove('hidden');
    draw();
  });
}

/* ---------- экран проверки и перекадровка ---------- */

function fillReviewPages() {
  const sel = $('#review-page');
  const current = Number(sel.value);
  sel.textContent = '';
  const pages = Array.from(state.cells.keys()).sort((a, b) => a - b);
  for (const p of pages) {
    sel.append(el('option', { value: String(p), text: `Страница ${p + 1} (${state.cells.get(p).length} ячеек)` }));
  }
  if (pages.includes(current)) sel.value = String(current);
}

function currentReviewPage() {
  return Number($('#review-page').value || 0);
}

function renderReviewGrid() {
  const page = currentReviewPage();
  const cells = state.cells.get(page);
  const grid = $('#sample-grid');
  if (!cells) {
    grid.textContent = '';
    grid.append(el('div', { class: 'hint', text: 'Сначала загрузите фото шаблона.' }));
    return;
  }
  renderSampleGrid(grid, cells, {
    onEdit: (idx) => openCropEditor(page, idx),
  });
}

async function openCropEditor(pageIdx, cellIdx) {
  const existing = state.cells.get(pageIdx)?.[cellIdx];
  if (existing?.fromProfile) {
    toast('Этот образец загружен из профиля. Для перекадровки заново загрузите фото шаблона.', true);
    return;
  }
  const preview = await requestPreview(1500);
  if (!preview) { toast('Нет обработанного изображения', true); return; }
  const cells = state.cells.get(pageIdx);
  const item = templatePageItems(pageIdx)[cellIdx];
  const rectDefault = rectForCell(pageIdx, cellIdx);
  const sample = cells[cellIdx];
  const baselineY = rectDefault.baselineY;
  const rect = sample?.rect
    ? { ...sample.rect }
    : { x: rectDefault.x, y: rectDefault.y, w: rectDefault.w, h: rectDefault.h };
  const baselinePct = clamp_((baselineY - rect.y) / rect.h, 0.35, 0.98);

  cropModal.open({
    title: `Ячейка «${item?.label ?? cellIdx}» · страница ${pageIdx + 1}`,
    gray: preview.gray, grayW: preview.w, grayH: preview.h, scale: preview.scale,
    rect, baselinePct,
    onPreview: async (r, pct) => {
      const res = await recropCell(pageIdx, cellIdx, { ...r, baselineY: r.y + r.h * pct });
      if (!res.ok) throw new Error(res.error || 'Ошибка');
      if (res.empty) { cells[cellIdx] = { empty: true, key: item.key, label: item.label, rect: r, cellIndex: cellIdx }; return null; }
      cells[cellIdx] = res;
      return { mask: res.mask, w: res.w, h: res.h };
    },
    onSave: async (r, pct) => {
      const res = await recropCell(pageIdx, cellIdx, { ...r, baselineY: r.y + r.h * pct });
      if (res.ok) cells[cellIdx] = res.empty
        ? { empty: true, key: item.key, label: item.label, rect: r, cellIndex: cellIdx }
        : res;
      rebuildProfile();
      renderReviewGrid();
      recompute();
      toast('Ячейка обновлена');
    },
    onEmpty: () => {
      cells[cellIdx] = { empty: true, key: item.key, label: item.label, rect, cellIndex: cellIdx };
      rebuildProfile();
      renderReviewGrid();
      recompute();
    },
  });
}

function rectForCell(pageIdx, cellIdx) {
  const P = PX_PER_MM;
  const idx = cellIdx;
  const col = idx % SHEET.cols;
  const row = (idx / SHEET.cols) | 0;
  return {
    x: (SHEET.gridLeft + col * SHEET.cellW) * P,
    y: (SHEET.gridTop + row * SHEET.cellH) * P,
    w: SHEET.cellW * P,
    h: SHEET.cellH * P,
    baselineY: (SHEET.gridTop + row * SHEET.cellH + SHEET.baselineFromTop) * P,
  };
}

/* ============================== вариант B: ручная разметка ============================== */

function initManualEditor() {
  const canvas = $('#manual-canvas');
  let dragging = null;

  $('#manual-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const src = await fileToImageData(file, 2200);
      state.manualSource = src;
      state.manualRect = null;
      canvas.classList.remove('hidden');
      $('#manual-controls').classList.remove('hidden');
      drawManual();
      setStatus('#manual-status', 'Обведите рамкой букву (или пару букв) и нажмите «Добавить образец».');
    } catch (err) {
      setStatus('#manual-status', 'Не удалось прочитать изображение: ' + err.message, 'err');
    }
  });

  function drawManual() {
    const src = state.manualSource;
    if (!src) return;
    const maxW = Math.min(900, $('#panel-profile').clientWidth - 40);
    const scale = maxW / src.w;
    canvas.width = Math.round(src.w * scale);
    canvas.height = Math.round(src.h * scale);
    canvas.style.height = 'auto';
    const ctx = canvas.getContext('2d');
    const tmp = document.createElement('canvas');
    tmp.width = src.w; tmp.height = src.h;
    tmp.getContext('2d').putImageData(src.data, 0, 0);
    ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
    if (state.manualRect) {
      const r = state.manualRect;
      const pct = Number($('#manual-base').value) / 100;
      ctx.strokeStyle = '#e5484d';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = '#2f6fdd';
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(r.x, r.y + r.h * pct);
      ctx.lineTo(r.x + r.w, r.y + r.h * pct);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    canvas._scale = scale;
  }

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    const scale = canvas._scale || 1;
    return {
      x: (e.clientX - r.left) * (canvas.width / r.width) / scale,
      y: (e.clientY - r.top) * (canvas.height / r.height) / scale,
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = point(e);
    const cur = state.manualRect;
    const inside = cur && p.x >= cur.x && p.x <= cur.x + cur.w && p.y >= cur.y && p.y <= cur.y + cur.h;
    dragging = inside
      ? { mode: 'move', ox: p.x - cur.x, oy: p.y - cur.y }
      : { mode: 'new', start: p };
    if (!inside) state.manualRect = { x: p.x, y: p.y, w: 1, h: 1 };
    drawManual();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const p = point(e);
    if (dragging.mode === 'move') {
      state.manualRect = { ...state.manualRect, x: p.x - dragging.ox, y: p.y - dragging.oy };
    } else {
      const s = dragging.start;
      state.manualRect = {
        x: Math.min(s.x, p.x), y: Math.min(s.y, p.y),
        w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y),
      };
    }
    drawManual();
  });
  const stop = () => { dragging = null; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  $('#manual-base').addEventListener('input', drawManual);

  $('#manual-clear').addEventListener('click', () => {
    state.manualRect = null;
    drawManual();
    setStatus('#manual-status', 'Обведите новую рамку.');
  });

  $('#manual-add').addEventListener('click', () => {
    const src = state.manualSource;
    const rect = state.manualRect;
    const key = ($('#manual-char').value || '').trim();
    if (!src || !rect || rect.w < 6 || rect.h < 6) { toast('Сначала обведите букву', true); return; }
    if (!key) { toast('Укажите символ', true); return; }
    try {
      const scale = canvas._scale || 1;
      const full = { x: rect.x * scale, y: rect.y * scale, w: rect.w * scale, h: rect.h * scale };
      const gray = toGray(src.data.data, src.w, src.h);
      const thr = Number($('#manual-threshold').value);
      let bin = binarizeAdaptive(gray, src.w, src.h, { inkMax: thr, inkMin: 90, delta: 55 });
      bin = dropSmallComponents(bin, src.w, src.h, 8);
      const baselineY = full.y + full.h * (Number($('#manual-base').value) / 100);
      const cell = extractCell(bin, src.w, { ...full, baselineY }, 3);
      if (cell.empty) { setStatus('#manual-status', 'В рамке не найдено чернил. Опустите порог или увеличьте рамку.', 'err'); return; }
      const ppm = estimateManualPPM(cell, key);
      const sample = makeProfileSample({
        mask: cell.mask, w: cell.w, h: cell.h,
        entry: cell.entry, exit: cell.exit, baseline: cell.baseline,
      }, ppm, key);
      state.manual.push({ key, sample });
      rebuildProfile();
      recompute();
      setStatus('#manual-status', `Добавлен образец «${key}» (${cell.w}×${cell.h} px, ${ppm.toFixed(1)} px/мм). Всего: ${state.manual.length}.`, 'ok');
      state.manualRect = null;
      drawManual();
    } catch (err) {
      setStatus('#manual-status', 'Ошибка: ' + err.message, 'err');
    }
  });
}

function estimateManualPPM(cell, key) {
  // Для букв, стоящих на базовой линии, можно оценить реальный рост строчных.
  let top = Infinity;
  for (let y = 0; y < cell.h; y++) {
    for (let x = 0; x < cell.w; x++) if (cell.mask[y * cell.w + x]) { top = y; break; }
    if (top !== Infinity) break;
  }
  if (XHEIGHT_CHARS.includes(key[0]) && key.length === 1 && top !== Infinity) {
    const above = cell.baseline - top;
    if (above > 8 && above < 600) return above / 7;
  }
  return profilePpm(state.profile);
}

/* ============================== вариант C: рисование ============================== */

function initDrawPad() {
  const canvas = $('#draw-canvas');
  const pad = createDrawPad(canvas);
  pad.setPenWidth(Number($('#draw-width').value));
  $('#draw-width').addEventListener('input', () => pad.setPenWidth(Number($('#draw-width').value)));
  $('#draw-clear').addEventListener('click', () => { pad.clear(); setStatus('#draw-status', ''); });
  $('#draw-save').addEventListener('click', () => {
    const key = ($('#draw-char').value || '').trim();
    if (!key) { toast('Укажите символ', true); return; }
    const res = pad.extract();
    if (!res) { toast('Нарисуйте букву', true); return; }
    const sample = makeProfileSample(res, res.pxPerMM, key);
    state.drawn.push({ key, sample });
    rebuildProfile();
    recompute();
    setStatus('#draw-status', `Сохранён образец «${key}» (${state.drawn.filter((d) => d.key === key).length} шт.).`, 'ok');
    const chars = Array.from(key);
    const nextIdx = ALL_CHARS.indexOf(chars[chars.length - 1]);
    if (nextIdx >= 0 && chars.length === 1) $('#draw-char').value = ALL_CHARS[(nextIdx + 1) % ALL_CHARS.length];
    pad.clear();
  });
}

/* ============================== вариант D: шрифт ============================== */

function initFontImport() {
  $('#font-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatus('#font-status', 'Растеризация шрифта…');
    try {
      const res = await importFontFile(file);
      state.fontData = res;
      state.profile.source = 'font';
      if (!res.hasCyrillic) {
        setStatus('#font-status', `Шрифт «${res.fontName}» загружен, но в нём нет кириллицы — русский текст будет пустым.`, 'err');
      } else {
        setStatus('#font-status', `Шрифт «${res.fontName}»: символов ${Object.keys(res.samples).length}.`, 'ok');
      }
      rebuildProfile();
      recompute();
    } catch (err) {
      setStatus('#font-status', 'Ошибка: ' + err.message, 'err');
    }
  });
  $('#font-join').addEventListener('change', (e) => {
    state.fontJoin = e.target.checked;
    recompute();
  });
}

/* ============================== текст ============================== */

function initTextInput() {
  const area = $('#note-text');
  area.addEventListener('input', () => {
    state.text = area.value;
    scheduleRecompute();
  });

  $('#text-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      area.value = text;
      state.text = text;
      recompute();
      setStatus('#text-status', `Загружен ${file.name} — ${text.length} символов.`, 'ok');
    } catch (err) {
      setStatus('#text-status', 'Ошибка чтения: ' + err.message, 'err');
    }
    e.target.value = '';
  });

  $('#pdf-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatus('#text-status', 'Извлекаем текст из PDF…');
    try {
      const buf = await file.arrayBuffer();
      const text = await extractPDFText(buf, (p, t) => setStatus('#text-status', `Страница ${p} из ${t}…`));
      area.value = text;
      state.text = text;
      recompute();
      setStatus('#text-status', `Извлечено ${text.length} символов из ${file.name}.`, 'ok');
    } catch (err) {
      setStatus('#text-status', 'Не удалось прочитать PDF: ' + (err.message || err), 'err');
    }
    e.target.value = '';
  });

  for (const radio of $$('input[name="formula-mode"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        state.settings.formulaMode = radio.value;
        recompute();
      }
    });
  }
}

/* ============================== профиль: сохранение/загрузка ============================== */

async function refreshDBList(selectId) {
  const sel = $('#db-profiles');
  try {
    const list = await listProfilesInDB();
    sel.textContent = '';
    if (!list.length) {
      sel.append(el('option', { value: '', text: 'В браузере профилей нет' }));
      return [];
    }
    for (const p of list) {
      sel.append(el('option', {
        value: p.id,
        text: `${p.name} — ${p.glyphs} символов, ${formatDate(p.modified)}`,
      }));
    }
    if (selectId) sel.value = selectId;
    return list;
  } catch {
    sel.textContent = '';
    sel.append(el('option', { value: '', text: 'IndexedDB недоступен' }));
    return [];
  }
}

function initProfileUI() {
  $('#profile-name').addEventListener('input', (e) => {
    state.profile.name = e.target.value || 'Мой почерк';
  });

  $('#btn-profile-save').addEventListener('click', async () => {
    state.profile.name = $('#profile-name').value || 'Мой почерк';
    state.profile.modified = new Date().toISOString();
    state.baseGlyphs = cleanGlyphs(state.profile.glyphs);
    try {
      await saveProfileToDB(state.profile);
      await refreshDBList(state.profile.id);
      toast('Профиль сохранён в браузере (IndexedDB)');
    } catch (e) {
      toast('Не удалось сохранить: ' + e.message, true);
    }
  });

  $('#btn-profile-json').addEventListener('click', () => {
    state.profile.name = $('#profile-name').value || 'Мой почерк';
    downloadProfileJSON(state.profile);
  });
  $('#btn-profile-zip').addEventListener('click', async () => {
    state.profile.name = $('#profile-name').value || 'Мой почерк';
    try {
      await downloadProfileZIP(state.profile);
    } catch (e) {
      toast('Ошибка ZIP: ' + e.message, true);
    }
  });

  $('#profile-load').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const p = await loadProfileFromFile(file);
      adoptProfile(p);
      toast(`Профиль «${p.name}» загружен (${Object.keys(p.glyphs).length} символов)`);
    } catch (err) {
      toast('Ошибка чтения профиля: ' + err.message, true);
    }
    e.target.value = '';
  });

  $('#btn-db-load').addEventListener('click', async () => {
    const id = $('#db-profiles').value;
    if (!id) { toast('Выберите профиль из списка', true); return; }
    try {
      const p = await loadProfileFromDB(id);
      if (p) { adoptProfile(p); toast(`Открыт «${p.name}»`); }
      else toast('Профиль не найден', true);
    } catch (e) {
      toast('Не удалось открыть профиль: ' + e.message, true);
    }
  });

  $('#btn-db-delete').addEventListener('click', async () => {
    const id = $('#db-profiles').value;
    if (!id) { toast('Выберите профиль', true); return; }
    try {
      await deleteProfileFromDB(id);
      await refreshDBList();
      toast('Профиль удалён');
    } catch (e) {
      toast('Не удалось удалить: ' + e.message, true);
    }
  });
}

function adoptProfile(p) {
  state.baseGlyphs = cleanGlyphs(p.glyphs);
  state.profile = p;
  state.cells.clear();
  state.manual = [];
  state.drawn = [];
  // Образцы уже лежат в профиле — повторно добавлять их из fontData не нужно.
  state.fontData = null;
  $('#profile-name').value = p.name;
  rebuildProfile();
  hydrateReviewFromProfile();
  fillReviewPages();
  renderReviewGrid();
  updateProfileInfo();
  recompute();
  void contactSheet;
}

/* ============================== экспорт ============================== */

function setProgress(done, total, text) {
  const box = $('#export-progress');
  if (!total) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.querySelector('.bar').style.setProperty('--p', `${Math.round((done / total) * 100)}%`);
  box.querySelector('.txt').textContent = text || `${done} / ${total}`;
}

async function exportPDFUI() {
  if (!state.layout.pages.length) { toast('Нечего экспортировать — вставьте текст', true); return; }
  const btn = $('#btn-export-pdf');
  btn.disabled = true;
  try {
    await downloadPDF(state.layout.pages, effectiveSettings(), 'konzept.pdf',
      (d, t) => setProgress(d, t, `Страница ${d} из ${t}`));
    setProgress(0, 0);
    toast('PDF сохранён (300 dpi)');
  } catch (e) {
    toast('Ошибка экспорта: ' + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function exportPNGUI() {
  if (!state.layout.pages.length) { toast('Нечего экспортировать', true); return; }
  const btn = $('#btn-export-png');
  btn.disabled = true;
  try {
    await downloadPNGs(state.layout.pages, effectiveSettings(), 'konzept',
      (d, t) => setProgress(d, t, `Страница ${d} из ${t}`));
    setProgress(0, 0);
    toast('PNG сохранены');
  } catch (e) {
    toast('Ошибка: ' + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function exportTTFUI() {
  const status = $('#ttf-status');
  const stats = profileStats(state.profile);
  if (!stats.chars) { setStatus(status, 'Нет образцов для шрифта', 'err'); return; }
  setStatus(status, 'Собираю контуры…');
  try {
    const buf = await buildTTF(state.profile, { familyName: state.profile.name });
    downloadBytes(new Uint8Array(buf), 'moy-pocherk.ttf', 'font/ttf');
    setStatus(status, `Готово: ${stats.chars} глифов.`, 'ok');
  } catch (e) {
    setStatus(status, 'Ошибка: ' + e.message, 'err');
  }
}

/* ============================== инициализация ============================== */

const cropModal = createCropModal({
  modal: $('#crop-modal'),
  canvas: $('#crop-canvas'),
  result: $('#crop-result'),
  titleEl: $('#crop-title'),
  baseSlider: $('#crop-base'),
  btnSave: $('#crop-save'),
  btnEmpty: $('#crop-empty'),
  btnClose: $('#crop-close'),
});

function init() {
  if (init._done) return;
  init._done = true;
  initTabs();
  bindSettings(document, state.settings, () => {
    state.settings.__radius = thicknessRadiusMM(state.settings.thicknessMM, state.profile);
    scheduleRecompute();
  });
  $('#btn-reseed').addEventListener('click', () => {
    state.settings.seed = Math.floor(Math.random() * 900000) + 1000;
    const input = document.querySelector('[data-setting="seed"]');
    if (input) input.value = state.settings.seed;
    recompute();
  });

  $('#preview-dpi').addEventListener('change', (e) => {
    state.previewDPI = Number(e.target.value);
    renderPreview();
  });
  $('#preview-placeholders').addEventListener('change', (e) => {
    state.showPlaceholders = e.target.checked;
    renderPreview();
  });

  // A
  $('#btn-template-pdf').addEventListener('click', downloadTemplate);
  $('#btn-template-print').addEventListener('click', printTemplate);
  $('#scan-files').addEventListener('change', (e) => {
    handleScanFiles(e.target.files);
    e.target.value = '';
  });
  $('#scan-show-binary').addEventListener('change', async (e) => {
    if (!state.cells.size) return;
    await showScanPreview(e.target.checked ? 'binary' : 'gray');
  });
  $('#review-page').addEventListener('change', renderReviewGrid);
  $('#btn-apply-empty').addEventListener('click', async () => {
    const page = currentReviewPage();
    const cells = state.cells.get(page);
    if (!cells) return;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] && cells[i].empty) continue;
      if (!cells[i]) cells[i] = { empty: true };
    }
    rebuildProfile();
    renderReviewGrid();
    recompute();
    toast('Пустые ячейки пропущены');
  });

  initManualEditor();
  initDrawPad();
  initFontImport();
  initTextInput();
  initProfileUI();

  // Экспорт
  $('#btn-export-pdf').addEventListener('click', exportPDFUI);
  $('#btn-export-png').addEventListener('click', exportPNGUI);
  $('#btn-export-ttf').addEventListener('click', exportTTFUI);
  $('#btn-test-phrase').addEventListener('click', () => {
    $('#note-text').value = TEST_PHRASE;
    state.text = TEST_PHRASE;
    recompute();
    toast('Тестовая фраза подставлена');
  });

  $('#statusbar').textContent = `Шаблон: ${templatePageCount()} стр. · план: ${buildTemplatePlan().reduce((n, p) => n + p.length, 0)} ячеек`;

  rebuildProfile();
  fillReviewPages();
  renderReviewGrid();
  recompute();
  refreshDBList();

  // Открываем последний сохранённый профиль, если он есть.
  listProfilesInDB().then(async (list) => {
    if (!list.length) return;
    const sorted = list.slice().sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    const last = sorted[0];
    const p = await loadProfileFromDB(last.id);
    if (p && Object.keys(p.glyphs || {}).length) {
      adoptProfile(p);
      await refreshDBList(p.id);
      toast(`Автоматически открыт профиль «${p.name}»`);
    }
  }).catch(() => {});
}

void cellRects;
void computeAnchors;
void renderSampleGrid;

document.addEventListener('DOMContentLoaded', init);
if (document.readyState !== 'loading') init();
