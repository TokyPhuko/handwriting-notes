// Обёртка над Web Worker обработки фото.
// Лицензия: MIT.

let worker = null;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./scan.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, result } = e.data;
      const p = pending.get(id);
      if (p) {
        pending.delete(id);
        p.resolve(result);
      }
    };
    worker.onerror = (e) => {
      const err = new Error('Ошибка воркера обработки: ' + (e.message || 'неизвестно'));
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    };
  }
  return worker;
}

export function isScanWorkerReady() {
  return typeof Worker !== 'undefined';
}

export function processScan(payload, transfer = []) {
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, type: 'process', payload }, transfer);
  });
}

export function recropCell(pageIndex, cellIndex, rect) {
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, type: 'recrop', payload: { pageIndex, cellIndex, rect } });
  });
}

export function requestPreview(targetW = 1400) {
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, type: 'preview', payload: { targetW } });
  });
}

export function requestBinaryPreview(targetW = 1400) {
  const w = getWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, type: 'binaryPreview', payload: { targetW } });
  });
}
