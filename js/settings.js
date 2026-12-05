// Настройки рендера: значения по умолчанию и автоматическая привязка к элементам UI.
// Лицензия: MIT.

export const DEFAULT_SETTINGS = {
  // Почерк
  sizeMM: 7,
  lineMM: 12,
  wordMM: 2.5,
  overlapMM: 0.4,
  anchorStrength: 0.5,
  anchorClampMM: 0.6,
  rejectJoinMM: 0.8,
  skipJoinGapMM: 0.5,
  thicknessMM: 0,
  ink: '#16357a',
  // Случайность
  jitterBaselineMM: 0,
  tiltDeg: 1,
  sizeJitter: 0.03,
  alphaJitter: 0.06,
  seed: 42042,
  // Лист
  marginTop: 18,
  marginLeft: 22,
  marginRight: 15,
  marginBottom: 18,
  indentMM: 12,
  paragraphMM: 0,
  background: 'ruled',
  ruledColor: '#c9d6e8',
  gridMM: 5,
  redMargin: true,
  redMarginMM: 15,
  redMarginColor: '#e07a7a',
  // Текст
  formulaMode: 'font',
};

export function createSettings(overrides = {}) {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

const NUMERIC = new Set([
  'sizeMM', 'lineMM', 'wordMM', 'overlapMM', 'anchorStrength', 'anchorClampMM',
  'rejectJoinMM', 'skipJoinGapMM',
  'thicknessMM', 'jitterBaselineMM', 'tiltDeg', 'sizeJitter', 'alphaJitter', 'seed',
  'marginTop', 'marginLeft', 'marginRight', 'marginBottom', 'indentMM', 'paragraphMM',
  'gridMM', 'redMarginMM',
]);

const FMT = {
  sizeMM: (v) => `${v} мм`,
  lineMM: (v) => `${v} мм`,
  wordMM: (v) => `${v} мм`,
  overlapMM: (v) => `${v} мм`,
  anchorStrength: (v) => `${Math.round(v * 100)} %`,
  anchorClampMM: (v) => `${v} мм`,
  rejectJoinMM: (v) => `${v} мм`,
  skipJoinGapMM: (v) => `${v} мм`,
  thicknessMM: (v) => `${v > 0 ? '+' : ''}${v} мм`,
  jitterBaselineMM: (v) => `${v} мм`,
  tiltDeg: (v) => `${v}°`,
  sizeJitter: (v) => `${Math.round(v * 100)} %`,
  alphaJitter: (v) => `${Math.round(v * 100)} %`,
  indentMM: (v) => `${v} мм`,
  paragraphMM: (v) => `${v} мм`,
  redMarginMM: (v) => `${v} мм`,
};

/** Привязать все элементы с [data-setting] к объекту настроек. */
export function bindSettings(root, settings, onChange) {
  const outs = Array.from(root.querySelectorAll('[data-out]'));
  const refreshOutputs = () => {
    for (const o of outs) {
      const key = o.dataset.out;
      const v = settings[key];
      o.textContent = FMT[key] ? FMT[key](v) : String(v);
    }
  };

  for (const node of Array.from(root.querySelectorAll('[data-setting]'))) {
    const key = node.dataset.setting;
    if (!(key in settings)) continue;
    const apply = (fire = true) => {
      if (node.type === 'checkbox') settings[key] = node.checked;
      else if (NUMERIC.has(key)) settings[key] = Number(node.value);
      else settings[key] = node.value;
      refreshOutputs();
      if (fire) onChange(key);
    };
    if (node.type === 'checkbox') node.checked = Boolean(settings[key]);
    else node.value = settings[key];
    node.addEventListener('input', () => apply(true));
    node.addEventListener('change', () => apply(true));
  }

  // Пресеты цвета чернил.
  for (const sw of Array.from(root.querySelectorAll('[data-ink]'))) {
    sw.addEventListener('click', () => {
      settings.ink = sw.dataset.ink;
      const colorInput = root.querySelector('[data-setting="ink"]');
      if (colorInput) colorInput.value = settings.ink;
      onChange('ink');
    });
  }

  refreshOutputs();
  return { refreshOutputs };
}
