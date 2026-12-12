# Архитектура QueryAST Lens

Обзор того, как устроено приложение: откуда берутся результаты, где что хранится, как строятся графы и документы. English version: [ARCHITECTURE_EN.md](./ARCHITECTURE_EN.md). Список файлов с краткими описаниями — в [CONTRIBUTING](./CONTRIBUTING.md#project-architecture--key-files), хранение данных — в [DATA_AND_SECURITY](./DATA_AND_SECURITY.md).

## 1. Платформы и движки

Один и тот же интерфейс (React) работает в трёх оболочках:

| Оболочка | Как запускается | DuckDB | ClickHouse |
| :--- | :--- | :--- | :--- |
| **Десктоп** (Tauri 1, Rust) | `npm run tauri dev` / `npm run tauri build` | Нативный DuckDB 2.0.1 в Rust (`src-tauri/src/main.rs`), доступ к файлам на диске; также доступен DuckDB-WASM | HTTP-клиент на Rust (`reqwest`) |
| **Android** (Capacitor 6) | `npx cap …` (папку `android/` создаёт CI) | DuckDB-WASM в WebView | `CapacitorHttp` (обходит CORS); `COPY FROM` недоступен. Узкая раскладка, системная кнопка «Назад» (`@capacitor/app`) |
| **Веб, режим разработки** | `npm run dev` (`server.ts`, Express + Vite) | Пакет `@duckdb/node-api@2.0.1-r.1` на сервере (`/api/duckdb/*`) или DuckDB-WASM | Прокси сервера (`/api/clickhouse/*`) |

Однопоточный бандл `base` и worker загружаются локально. Если запуск не удался за 10 секунд или произошла ошибка, Lens повторяет попытку через jsDelivr с той же версией бандла. Пакет `@duckdb/duckdb-wasm@1.33.1-dev129.0` содержит DuckDB 2.0.1. Версию движка проверяет `SELECT version()`.

Определение среды: `isTauriEnvironment()` / `isCapacitorEnvironment()` (`src/lib/clickhouse.ts`) и флаг `isWasmMode` в `App.tsx`. Если ни Tauri, ни сервер Express недоступны, приложение переходит на DuckDB-WASM. Для обращений к серверу `fetchApiJson` пробует тот же адрес, затем `127.0.0.1`/`localhost` на портах 48291 и 3000.

## 2. Главный компонент

Почти вся логика состояния находится в одном компоненте `App()` (`src/App.tsx`, около 8 000 строк): вкладки, выполнение запросов, результаты, схема БД, граф, глобальные горячие клавиши, модальные окна. Вспомогательная логика вынесена в `src/utils`, `src/lib`, `src/editor`.

Особенности, о которых полезно знать при правках:
* Редактор и панель «Меню действий» отрисовываются в двух ветках JSX (обычный и развёрнутый макет, `isMaximizedSql`), поэтому изменения интерфейса редактора нужно вносить в обе.
* Глобальный обработчик клавиш (`keydown`, фаза перехвата) читает актуальные значения через `ref`-ы `current*`, потому что подписывается один раз (зависимость `[activeEngine]`). Новое действие добавляется: идентификатор и сочетание в `DEFAULT_HOTKEYS` (`SettingsModal.tsx`) → ветка в обработчике → обновление справочника в руководстве.
* Узкий экран (ширина до 767 px, как `max-md:` Tailwind) определяется по ширине окна, а не по платформе: `useIsNarrow` (`src/utils/useIsNarrow.ts`, одна подписка на `matchMedia`) в компонентах и `isNarrowNow()` в обработчиках. Раскладочные правки — классы `max-md:` и `narrow-scroll-x` (`index.css`: панель кнопок в одну строку с прокруткой пальцем); на ширине от 768 px вёрстка прежняя. На узком экране на виду либо редактор, либо граф, панель схемы выезжает справа. Кнопка «Назад» Android (`backPressRef` в `App.tsx`, только Capacitor) закрывает по порядку: меню и подтверждения → окна → выбранную ячейку → таблицу результата в редакторе → иначе сворачивает приложение.
* Единый стиль локализации: ключ — русский текст, английский вариант в `EN_DICT` (`src/utils/i18n.ts`). Язык меняется перезагрузкой страницы.

## 3. Выполнение запроса

```mermaid
flowchart TD
  A[Кнопка Execute / Ctrl+Enter / Action Menu] --> B[handleExecuteCurrentEngineQuery]
  B --> C{Активный движок}
  C -->|DuckDB| D[executeDuckDbQueryWithPagination]
  C -->|ClickHouse| E[executeClickhouseQueryWithPagination]
  D --> F[Подстановка переменных и секретов]
  E --> F
  F --> G{Режим выполнения}
  G -->|sequential| H[Все команды кроме последней выполняются как подготовительные]
  G -->|parallel| I[Команды запускаются одновременно, результат — таблица статусов]
  G -->|обычный| J[Добавление LIMIT / OFFSET]
  H --> J
  J --> K{Бэкенд}
  K -->|Tauri| L[invoke execute_query / execute_clickhouse_query_rust]
  K -->|WASM| M[queryDuckDbWasm]
  K -->|Express| N[fetch /api/...]
  K -->|Capacitor| O[CapacitorHttp]
  L --> P[updateEngineState]
  M --> P
  N --> P
  O --> P
```

Порядок обработки текста запроса:
1. `replaceVariablesInSql` (`src/lib/sqlUtils.ts`): `{{$имя=значение}}` и `{{$имя}}`; определения ищутся в выполняемом тексте и во всём тексте вкладки.
2. `replaceSecretsInSql` (`src/utils/vaultStorage.ts`): `{{ИМЯ}}` из разблокированного Vault. Если в тексте есть `{{`, а хранилище заблокировано, выполнение прекращается с сообщением.
3. Для режимов `sequential`/`parallel` текст делится на команды (`splitBySemicolonIgnoringQuotes`).
4. Постраничный `LIMIT`/`OFFSET` (размер страницы — настройка `duckDbMaxRows` / `clickhouseMaxRows`, по умолчанию 100, от 1 до 50 000). Если в последнем операторе найден `LIMIT <число>` верхнего уровня (вне CTE, подзапросов, строк и комментариев), лимит не добавляется на первой странице; на следующих страницах добавляется `OFFSET` (при собственном `LIMIT` или `UNION` — через подзапрос). ClickHouse дополнительно получает `FORMAT JSON` для `SELECT`/`SHOW`/`DESCRIBE`/`EXPLAIN`, если формат не указан.
5. `COPY … TO/FROM` для ClickHouse распознаётся до отправки (`parseClickhouseCopy`) и выполняется потоково на десктопе (Rust) либо через `CapacitorHttp` (только `TO`).
6. Для DuckDB после `CREATE/DROP/ATTACH/DETACH/RENAME` схема обновляется автоматически (настройка `autoUpdateSchema`).

Отмена: `AbortController` в интерфейсе плюс нативные команды `cancel_duckdb_query` (прерывание соединения DuckDB) и `cancel_clickhouse_query` (обрыв HTTP-запроса). Нативный слой DuckDB держит **одно** соединение под блокировкой, поэтому запросы выполняются по очереди. Остановка запроса гарантирована только в Tauri; в WASM и на dev-сервере прекращается лишь ожидание результата.

Три бэкенда (Tauri / WASM / Express) реализованы ветвлением внутри `executeDuckDbQueryWithPagination` и `executeClickhouseQueryWithPagination`: правки вносите во все ветки.

Потолок результата — 500 000 строк на запрос (Rust, WASM и ClickHouse); если строк больше, запрос заканчивается ошибкой, а не усечённым результатом. Это предел выдачи в интерфейс, а не памяти движка: в WASM проверка выполняется после получения Arrow-таблицы, в Express/DuckDB — после `stmt.all()`.

## 4. Результаты и вкладки

* Вкладки: `EditorTab` (`src/types/editorTab.ts`), до 9 штук плюс служебная вкладка «Меню действий» (`ACTION_MENU_TAB_ID`).
* Состояние результата (строки, ошибка, длительность, типы колонок, страница) хранится на уровне `App` для активной вкладки. `updateEngineState` пишет его либо в состояние React (запрос пришёл в активную вкладку), либо в IndexedDB (`resultStorage`, запрос из фоновой вкладки); при переключении вкладки результат читается обратно (в памяти кэшируется 3 последних).
* Сортировка и фильтры в таблице строят SQL-обёртку `SELECT * FROM (<исходный запрос>) AS _filtered_query WHERE … ORDER BY …` (`filteredSql.ts`); при повторном применении предыдущая обёртка снимается, чтобы запросы не вкладывались друг в друга.
* Автоматическая выгрузка Excel при `@excel_save` запускается из `updateEngineState` (см. [EXCEL_DIRECTIVES](./EXCEL_DIRECTIVES.md)).

### Исследование данных

`src/analysis/Explore.tsx` открывает отдельный Viewer Perspective 5.9.0 для физической таблицы DuckDB. React-компонент, SDK, плагины и WASM загружаются по требованию. Virtual Server использует текущее подключение: адаптер `transport.ts` передаёт нативные запросы в `src-tauri/src/analysis.rs` и декодирует Arrow IPC; Web/Android обращаются к DuckDB-WASM через `src/lib/duckdbWasm.ts`. Серверный Express/DuckDB и ClickHouse этим путём не обслуживаются.

* Datagrid запрашивает окна данных; лимит результата SQL-редактора не применяется. Отдельного лимита анализа по строкам/байтам нет. Графики и экспорт могут читать большие ответы; экспорт страницами собирает итоговый файл в памяти.
* Служебные представления и временные таблицы живут в том же подключении. Возврат в редактор сохраняет исследование; закрытие, смена источника и переподключение освобождают Viewer, клиент, Virtual Server и локальные обработчики. Общие модули/WASM остаются в кэше. Нового постоянного хранилища настроек исследования нет.
* `viewSql.ts` записывает выполненные операции SDK по идентификатору View; `replaySql.ts` изолирует временные объекты, а итоговый SELECT строится SDK для всего результата активной панели. `formatReplaySql.ts` сохраняет исходный скрипт при ошибке форматтера или изменении токенов. Воспроизведение требует неизменного источника и детерминированных вычислений; это данные View, а не оформление графика.
* `exportMenu.ts` / `exportData.ts` направляют штатное меню в общий механизм сохранения Lens. CSV/JSON/NDJSON/Arrow читаются страницами; LZ4/ZSTD сжимают Arrow IPC без изменения схемы и значений. ZSTD-WASM загружается только при соответствующем экспорте; нативный IPC передаётся без этого сжатия.
* Общие RU/EN-подписи и числовая локаль относятся к экрану исследования. Locale настраивается до создания кэшей форматтеров; worker графиков получает значение локали при создании. Глобальные `Intl` и `navigator.languages` не меняются. Адресные патчи SDK и проверки описаны в [CONTRIBUTING](./CONTRIBUTING.md#проверка-кода-и-автотесты).

## 5. Схема БД

`fetchDuckDbSchema` и аналог для ClickHouse читают каталоги базы (для ClickHouse — `system.*`) и строят дерево схемы для панели и автодополнения. Результат кэшируется в IndexedDB (`schemaDbCache`), записи старше 7 дней очищаются.

### Дерево файлов

Нижняя часть панели «Схема и файлы» — `FileTreePanel.tsx`. Чистая логика — `src/utils/fileTree.ts` (сортировка, фильтр, проверка имён, `planMove`, пересчёт путей `remapPath`). Источник списка — `FileTreeProvider`: в Tauri (`createTauriProvider`, `fileTreeProviders.ts`) папки читает Rust-команда `list_dir`; в браузере и на Android (`createVfsProvider`) — виртуальная ФС DuckDB-WASM, без операций над файлами. Операции (`ops`: «Показать в проводнике», «Открыть с помощью…», переименование, перенос в папку, удаление в корзину) есть только у провайдера Tauri и реализованы командами `src-tauri/src/fstree.rs`: `reveal_path`, `open_with`, `rename_path`, `move_path`, `trash_path`. После переименования и переноса `App.handleTreePathChanged` переписывает `filePath` вкладок, открытых из этих файлов. Перетаскивание файла в редактор передаёт `text/plain` (путь в кавычках), перенос внутри дерева использует отдельный тип данных `application/x-queryast-path`; цель переноса — папка (для файла — его папка, для пустого места — корень), неудача показывается кратким красным выделением цели. Порядок сортировки хранится в сессии (`SavedSession.filesSort`).

## 6. SQL-граф

```
SQL (выделение или весь текст)
  → parseSqlToAst            (astToGraph.ts: деление на запросы, node-sql-parser + эвристики)
  → astToGraph               (карточки источников (таблица, CTE, подзапрос) и результата; JOIN — подписанные стрелки; WHERE, GROUP BY, HAVING, ORDER BY, LIMIT — чипы на карточках; рамки вокруг CTE и подзапросов)
  → getLayoutedElements      (dagre по блокам + ортогональные маршруты стрелок: treeLayout.ts, edgePath.ts; LR или TB)
  → React Flow               (CustomNodes.tsx; подсветка lineage в App.tsx)
```

* Разбор: для DuckDB, ClickHouse, Oracle/PL и PostgreSQL используется грамматика PostgreSQL из `node-sql-parser`; названия остальных диалектов передаются парсеру в нижнем регистре; процедуры, `COPY`, `CREATE … AS`, `UNION`, DML и сложные `WITH` обрабатываются собственными эвристиками. Если разбор не удался, делается запасной разбор SELECT; запросы, не поддавшиеся разбору в многозапросном файле, пропускаются.
* Несколько запросов (`;`): блок каждого запроса раскладывается отдельно; при `LR` блоки идут друг под другом, при `TB` — вправо; над блоком стоит компактный заголовок «Query N» со сворачиванием. Рёбер между запросами нет.
* Экспорт графа: изображения (`graphExport.ts`, `html-to-image`; на время экспорта отключается отрисовка только видимых узлов), JSON, XML, Mermaid, Draw.io (`exportGraphText`).

## 7. Mermaid и Markdown

* Кнопка **Markdown**: если текст похож на чистый Mermaid (`looksLikeMermaid`), строится интерактивный граф (`mermaidParse.ts` или `erParse.ts` для `erDiagram` → `mermaidToGraph.ts` с раскладкой dagre → `edgePath.ts`: порты на сторонах узлов и ортогональные линии: изломы в зазорах между колонками, шина слияний, коридоры обратных рёбер, подписи рядом с линией; `direction` в подграфе — отдельная раскладка → узлы и рёбра `MermaidNodes.tsx`). Иначе открывается документ.
* Документ: собственный рендерер `markdown.ts` (без внешних библиотек Markdown) → очистка DOMPurify → `MarkdownPreview.tsx`. Блоки ` ```mermaid ` рисуются статичным SVG (`mermaidSvg.ts`) на том же разборе; поддерживаются `flowchart`/`graph` и `erDiagram`; геометрия рёбер (`edgePath.ts`) общая с интерактивным графом.
* Копирование в Word: обработчик `copy` формирует HTML (диаграммы — PNG в `data:`-адресах). Экспорт документа картинкой: `documentExport.ts` с ограничением размера холста `canvasLimits.ts`.
* Документ и граф в области графа не показываются одновременно: открытый документ скрывает граф.

## 8. Редактор SQL

`SqlEditor.tsx` — оболочка над CodeMirror 6 с прежним внешним интерфейсом (`SqlEditorRef`: `getSelection`, `replaceSelection`, `setSelectionRange`, `replaceRange`, `focus`, `openSearch`). Чистые операции над текстом (перемещение строк, регистр, вставка в начало/конец строк) вынесены в `src/editor/editorOps.ts` и покрыты тестами. Подсветка для просмотра ячеек и предпросмотра сниппетов вне редактора — `src/utils/sqlHighlight.ts`. Сочетания клавиш редактора сопоставляются через `src/editor/hotkeysMatch.ts`.

## 9. Excel

`exportToExcel` (`excelExporter.ts`): настройки → переопределения из директив → листы (разбиение, исключение колонок) → оформление, группировка, итоги → запись `exceljs` → сохранение (`exportUtils.downloadFileWithFallback`: диалог или заданный путь в Tauri, «Поделиться» на Android, скачивание в браузере). С `@template` / `@template_values` (десктоп) вместо этого читается готовый `.xlsx` и заполняется по маркеру `[[table]]` / `[[rows]]` (`excelTemplate.ts`). Подробности — [EXCEL_DIRECTIVES](./EXCEL_DIRECTIVES.md).

## 10. Хранение данных

Три слоя: `localStorage` (настройки, сессия), IndexedDB (результаты, версии, сниппеты, кэш схем, Vault) и файлы через Tauri (файл синхронизации, сохраняемые SQL и Excel). Полный перечень ключей, баз и правил синхронизации — в [DATA_AND_SECURITY](./DATA_AND_SECURITY.md).

## 11. Тесты и сборка

* Тесты: `tests/*.test.ts`, Vitest (`npm test`). Покрыты чистые утилиты, хранилища (на `fake-indexeddb`), разбор и раскладка графов, Markdown, Mermaid, Excel и заполнение шаблонов (в том числе с реальным `exceljs`). Нормализация обычных результатов WASM проверяется на заглушках Arrow; интеграционные проверки исследования запускают DuckDB-WASM. Часть проверок анализирует текст исходников, а не поведение приложения.
* В `src-tauri/src/` есть модульные тесты Rust: `cargo test --manifest-path src-tauri/Cargo.toml`. Workflow `Tests` запускает проверку типов, Vitest, `tests/analysis/*.check.ts` и SQL replay на DuckDB-WASM. `Analysis native Arrow` запускает тесты `analysis::tests` в Rust и сравнивает IPC с WASM-эталоном; `Analysis export compatibility` проверяет файлы, HTML и PNG в браузере. Полный набор тестов Rust отдельно не запускается. `tests/vaultStorage.test.ts` проверяет разбор URI, а не шифрование или жизненный цикл Vault.
* Сборка и релиз: [CONTRIBUTING](./CONTRIBUTING.md#release-build-ci).
* Проверка типов: `npm run lint` (`tsc --noEmit`) охватывает только `src/**`; `server.ts` и `tests/` не проверяются.
