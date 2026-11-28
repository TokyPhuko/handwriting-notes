// Символьный набор: русский язык + знаки препинания, частые пары букв.
// Лицензия: MIT (см. LICENSE).

export const LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';
export const UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
export const DIGITS = '0123456789';
// . , : ; ! ? - — ( ) " « » % № + = /
export const PUNCT = '.,:;!?-—()"«»%№+=/';
export const LATIN_LOWER = 'abcdefghijklmnopqrstuvwxyz';
export const LATIN_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// Математика: знаки действий, отношений, кнопки degrees/углы, стрелки, скобки.
export const MATH = '±×÷≠≈≤≥√∫∑∞π→←^_{}[]<>|·°';

export const ALL_CHARS = Array.from(
  LOWER + UPPER + DIGITS + PUNCT + LATIN_LOWER + LATIN_UPPER + MATH,
);
/** Число различных символов в наборе (для статистики профиля). */
export const CHARSET_SIZE = ALL_CHARS.length;

/**
 * Частые пары букв русского языка (по убыванию частотности).
 * Если пара есть в профиле — она набирается целиком.
 */
export const PAIRS = [
  'ст', 'но', 'на', 'то', 'ов', 'ер', 'ра', 'ко', 'ль', 'ен', 'ни', 'ть',
  'ие', 'по', 'ре', 'ка', 'ла', 'ет', 'ор', 'не', 'ал', 'ан', 'ти', 'ол',
  'ва', 'ны', 'ем', 'ий', 'го', 'да', 'при', 'по', 'ро', 'со', 'та', 'ра',
  'ли', 'ут', 'же', 'ло', 'ве', 'ас', 'ом', 'еб', 'сп', 'ств', 'но', 'ов',
  'пр', 'из', 'об', 'од', 'ог', 'ат', 'ел', 'на', 'пер', 'ор', 'ск', 'ия',
  'ые', 'ым', 'их', 'ым', 'ей', 'ул', 'ын', 'ик', 'ам', 'ов', 'ин', 'ым',
].filter((p, i, arr) => arr.indexOf(p) === i);

/** Двухбуквенные пары из списка PAIRS (только длина 2). */
export const PAIRS2 = PAIRS.filter((p) => p.length === 2);

/** Буквы, по которым оценивается высота строчных (x-height). */
export const XHEIGHT_CHARS = ['о', 'с', 'а', 'е', 'в', 'н', 'з'];

export function isWordChar(ch) {
  return /[А-Яа-яЁёA-Za-z0-9]/.test(ch);
}

export function isCyrillic(ch) {
  return /[А-Яа-яЁё]/.test(ch);
}
