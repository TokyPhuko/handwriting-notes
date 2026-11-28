// Хранение профилей: IndexedDB (локально) + экспорт JSON/ZIP.
// Свой обёрточный код поверх IndexedDB (зависимость idb не используется, т.к. ISC
// вне списка разрешённых лицензий MIT/BSD/Apache).
// Лицензия: MIT.

import { zipSync, unzipSync } from '../vendor/fflate/fflate.mjs';
import { bytesToBase64, base64ToBytes, downloadBytes, formatDate } from './util.js';
import { profileToJSON, profileFromJSON, contactSheet } from './profile.js';

const DB_NAME = 'handwriting-notes';
const DB_VERSION = 1;
const STORE = 'profiles';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const result = fn(store);
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function saveProfileToDB(profile) {
  const data = profileToJSON({ ...profile, _maskCache: undefined });
  await tx('readwrite', (s) => s.put(data));
  return data.id;
}

export async function listProfilesInDB() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).map((p) => ({
      id: p.id, name: p.name, modified: p.modified, created: p.created,
      glyphs: Object.keys(p.glyphs || {}).length,
    })));
    req.onerror = () => reject(req.error);
  });
}

export async function loadProfileFromDB(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result ? profileFromJSON(req.result) : null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteProfileFromDB(id) {
  return tx('readwrite', (s) => s.delete(id));
}

/** JSON-файл профиля. */
export function profileJSONBytes(profile) {
  const json = JSON.stringify({ ...profileToJSON(profile), format: 'handwriting-profile', formatVersion: 1 }, null, 2);
  return new TextEncoder().encode(json);
}

export function downloadProfileJSON(profile) {
  downloadBytes(profileJSONBytes(profile), `${safeName(profile.name)}.json`, 'application/json');
}

/** ZIP: profile.json + контактный лист + readme. */
export async function downloadProfileZIP(profile) {
  const json = profileJSONBytes(profile);
  const sheet = contactSheet(profile);
  const png = await new Promise((res) => sheet.toBlob((b) => b.arrayBuffer().then(res), 'image/png'));
  const readme = new TextEncoder().encode(
    `Профиль почерка «${profile.name}»\n` +
    `Создан: ${formatDate(profile.created)}\n` +
    `Обновлён: ${formatDate(profile.modified)}\n` +
    `Символов: ${Object.keys(profile.glyphs).length}\n\n` +
    `Файлы:\n  profile.json — профиль (маски + метрики входа/выхода штриха)\n` +
    `  preview.png — контактный лист образцов\n\n` +
    `Сгенерировано локальным приложением «Рукописные конспекты». Данные никуда не отправлялись.\n`,
  );
  const files = {
    'profile.json': json,
    'preview.png': new Uint8Array(png),
    'README.txt': readme,
  };
  const zipped = zipSync(files, { level: 6 });
  downloadBytes(zipped, `${safeName(profile.name)}.zip`, 'application/zip');
}

function safeName(name) {
  return String(name || 'profil').replace(/[^\wа-яА-ЯёЁ\- ]+/g, '').trim().replace(/\s+/g, '-') || 'profil';
}

/** Загрузка профиля из JSON/ZIP. */
export async function loadProfileFromFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.zip')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const files = unzipSync(bytes);
    const entry = files['profile.json'] || Object.values(files)[0];
    if (!entry) throw new Error('В ZIP нет profile.json');
    return profileFromJSON(JSON.parse(new TextDecoder().decode(entry)));
  }
  const text = await file.text();
  return profileFromJSON(JSON.parse(text));
}

/** Подсказка: есть ли незакрытые ячейки. */
export { formatDate };
