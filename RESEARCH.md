# Исследование: генератор рукописных конспектов (браузерный, русский)

Дата: 2026-11-28. Репозитории клонированы в `research/` (глубина 1).

## 0. Сводка лицензий

| Репозиторий | Лицензия | Копирайт | Решение |
|---|---|---|---|
| handwright | MIT | © 2026 William Zujkowski | берём идеи и переписываем формулы на JS |
| handwrite (cod-ed) | MIT | © 2020 codEd | берём идеи; **`svgtottf.py` — производная GPL-3.0 (pteromys/svgs2ttf), не копируем** |
| handwrite-web (ipuccio) | MIT | © 2022 Builtree | берём идеи |
| Handwriter | MIT | © 2021 sherlockdoyle | берём идеи артефактов |
| handwritinggenerator | **LICENSE отсутствует** | — | **только идеи и числовые константы как спецификация, код не копируем** |
| handwritten.js | MIT | © 2020 alias-rahil | берём идеи; **`src/dataset.json` — GPL-источник (GDGVIT/HandWriter), не копируем** |
| text-to-handwriting (saurabhdaware) | MIT | © 2020 Saurabh Daware | берём идеи вёрстки листа и экспорта |

Скрытые риски: `handwrite/svgtottf.py` (GPL-3.0), `handwritten.js/src/dataset.json` (GPL-3.0),
шрифт `Caveat` в тестах handwright (SIL OFL 1.1). Ни один из этих файлов в проект не копируется.

## 1. Что берём по каждой теме

### Печатный шаблон (handwright, `engine/worksheet/generator.py`)
- Ячейка со светло-серыми направляющими (baseline/x-height/ascender = 0.25/0.55/0.80 высоты),
  подпись символа — серым 0.5–0.92, чтобы её фильтровать по яркости.
- 4 залитых чёрных квадрата-маркера по углам, 8 мм.
- **QR с метаданными страницы** (колонки, лейблы ячеек) → боксы ячеек считаются аналитически,
  поиск линий сетки не нужен. У нас геометрия известна и без QR (мы сами генерируем файл),
  но идею «всё считается из известной сетки» берём.
- Константы: `MARKER_SIZE_MM=8`, `MARGIN_X/Y_MM=15`, `TARGET_DPI=150`, `_mm_to_px(mm,dpi)`.
- Варианты символов: строчные ×3, прописные ×2, цифры ×2.

### Поиск маркеров и перспектива (handwright `engine/segmentation/detector.py`)
- Адаптивный порог → контуры → фильтры: площадь 0.1–2 % кадра, квадратность `|1-bw/bh|≤0.35`,
  solidity ≥ 0.8, `approxPolyDP(0.04*peri)` даёт 4 вершины.
- Назначение углов квадратов углам листа (ближайший свободный理想 угол), затем `getPerspectiveTransform`
  и `warpPerspective` в эталон `TARGET_W×TARGET_H`.
- Боксы ячеек — аналитический расчёт `x = grid_left + col*col_stride`.

### Вырезка символов (handwright `engine/glyphs/extractor.py`, handwrite `sheettopng.py`)
- Адаптивный порог внутри ячейки (block 11, C 5) — серые подписи/подсказки (0.92) не проходят как чернила.
- Tight-crop по bounding box + padding 10 % (handwright) или ROI ±7/16 ячейки (handwrite) —
  геометрическая защита от печатной рамки.
- RGBA: альфа = маска чернил.
- handwrite фильтрует печатное тем, что берёт **только четырёхугольные контуры**.
- handwrite `set_bearings` — таблица боковых полей, включая **отрицательные** (`j:-70`, `t:-10`),
  это и есть слияние букв; `set_kerning` — классы кернинга (script жёстко `latn`, для нас нужен `cyrl`).

### Слитность/метрики (handwritinggenerator `Font.cs`, `FontAligner.cs`, `TextRenderer.cs`)
- На каждый образец хранятся `leftMargins` / `rightMargins` (вход/выход) рядом с картинкой,
  внутри zip-профиля `.hfs` лежит `margins.xml` → **формат профиля: картинка + метрики**.
- `FindCoreRegion()`: гистограмма строк по строчным буквам, cutoff 5 % → полоса x-height.
- `FindMargin(right)`: идём по столбцам от края, первый столбец с ≥3 «чернильными» пикселями в 3×3.
- Раскладка: `unit.x = x - leftMargin`, `rightBorderX = x + rightMargin`,
  `newX = x + (right - left + letterDistance)` → буквы сливаются без GSUB.
- Выбор варианта — равновероятный (`random.Next(count)`); **антиповтор и веса по контексту
  описаны только в handwright SPEC §7 — реализуем сами (это наше преимущество).**
- Лист: A4 21×29.7 см, поля 1 см, первый интервал 1.5 см, между строк 0.8 см, 36 строк.

### Искусственные артефакты (Handwriter `writing_artifact.py`)
Утолщение (`addWeighted(img,0.5, erode,0.5)`), сдвиг по картам Перлина, наклон блоков строк
(4 режима, вероятности 1:2:3:1), затухание чернил, зачёркивание ошибок по HSV-маске красного.
Мы берём минимум: сдвиг базовой, наклон строки, вариативность размера/прозрачности.

### Текст → рукописный PDF (handwritten.js)
- Растровые варианты символов (6 шт.), страница 2480×3508 (A4 @300 dpi), оверлей `ruled`,
  цвета чернил, API `{outputType, ruled, inkColor}`. Кернинга/лигатур нет вовсе.
- Картинки/PDF: `jsPDF('p','pt','a4')` + `addImage(...)` (см. text-to-handwriting `helpers.mjs`).

### Вёрстка листа и экспорт (text-to-handwriting, MIT)
- `.page-a { width:400px; height: calc(11.7*400/8.3) }` — пропорция A4; поля 50 px, розовые линейки;
  линейка строки — `linear-gradient` + `background-size:100% 1.5em`.
- `html2canvas(pageEl, {scale})` для картинок, многостраничность через `scrollHeight/514`.
- Загрузка своего шрифта: `new FontFace('temp-font', arrayBuffer)` → `document.fonts.add(f)`.

### GSUB/лигатуры
**Ни один изученный репозиторий не реализует лигатур (GSUB liga/dlig).** GPOS-кернинг есть только
в handwrite (FontForge, script `latn`); в handwright GSUB упомянут только в SPEC, в коде нет.
**Вывод: полагаться на лигатуры нельзя — делаем собственный canvas-рендерер с якорями
входа/выхода штриха (как `leftMargins/rightMargins` в handwritinggenerator).**

### Кириллица
Полная поддержка только в `handwritinggenerator` (33+33 буквы + `ё`, слоговые переносы, но нет
LICENSE). В handwright/handwrite/handwritten.js — только латиница. В text-to-handwriting —
свой шрифт через FontFace. **Символьные наборы расширяем сами.**

## 2. Итоговая таблица «что делаем»

| Решение | Источник | Лицензия источника |
|---|---|---|
| 4 угловых маркера + гомография + аналитическая сетка ячеек | handwright | MIT |
| Серые подписи фильтруются по яркости; tight-crop + padding | handwright, handwrite | MIT |
| Профиль = маска PNG + (вход, выход, baseline) на образец | идея из handwritinggenerator | **нет лицензии → только идея** |
| Слияние по якорям вместо GSUB (собственный рендерер) | идея из handwritinggenerator | **нет лицензии → только идея** |
| Антиповтор вариантов + веса по контексту | handwright SPEC §7 (в коде не реализовано) | MIT |
| Словарь отрицательных боковых полей/кернинга | handwrite | MIT |
| Страница 2480×3508, растровые варианты, `ruled` | handwritten.js, text-to-handwriting | MIT |
| `FontFace` для своего .ttf/.otf | text-to-handwriting | MIT |
| jsPDF для шаблона и экспорта | npm `jspdf` | MIT |

## 3. Список литературы

1. https://github.com/williamzujkowski/handwright — MIT
2. https://github.com/cod-ed/handwrite — MIT (с исключением `svgtottf.py`: GPL-3.0 производная)
3. https://github.com/ipuccio/handwrite — MIT
4. https://github.com/sherlockdoyle/Handwriter — MIT
5. https://github.com/Equbuxu/handwritinggenerator — **лицензия не указана**
6. https://github.com/alias-rahil/handwritten.js — MIT (датасет — GPL, не используется)
7. https://github.com/saurabhdaware/text-to-handwriting — MIT
8. https://github.com/pteromys/svgs2ttf — GPL-3.0 (не используется)
9. https://github.com/GDGVIT/HandWriter — GPL-3.0 (датасет не используется)
10. https://github.com/parallax/jsPDF — MIT
11. https://mozilla.github.io/pdf.js/ — Apache-2.0
12. https://github.com/opentypejs/opentype.js — MIT
13. https://github.com/101arrowz/fflate — MIT
