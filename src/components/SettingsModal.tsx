import React, { useState, useEffect } from 'react';
import { X, Keyboard, RotateCcw, Settings, AlignLeft, Eye, Download, Upload, Plus, Trash2, Edit3, Check, Code, Zap, FileSpreadsheet, Palette, Columns, Calculator, Printer } from 'lucide-react';
import { downloadFileWithFallback } from '../utils/exportUtils';
import { AutocompleteTemplate, DEFAULT_AUTOCOMPLETE_TEMPLATES, getCustomAutocompleteTemplates } from '../editor/templates';
import { getVersions, importVersions, SqlVersionItem, cleanupOldVersions } from '../utils/versionHistory';
import { importSchemaCacheEntries, SchemaCacheEntry } from '../utils/schemaDbCache';
import { loadSnippetsFromDB, saveSnippetsToDB } from '../utils/snippetsStorage';
import { withoutTrash } from '../utils/snippetTrash';
import { isWorkspaceBundle, WORKSPACE_BUNDLE_APP } from '../utils/workspaceBundle';
import { Snippet } from './SqlSnippetsManager';
import { getSessionTabs, saveSessionTabs } from '../utils/sessionStorage';
import type { EditorTab } from '../types/editorTab';
import { VaultSettingsSection } from './VaultSettingsSection';
import { ExcelSettings } from '../types/excelSettings';
import { getSavedExcelSettings, saveExcelSettings, resetExcelSettings } from '../utils/excelSettingsStorage';
import { ExcelSettingsTab } from './ExcelSettingsTab';
import { t, changeLanguage, currentLang } from '../utils/i18n';

import { buildComboString, findHotkeyConflict } from '../editor/hotkeysMatch';
import { MAX_PAGE_ROWS, clampPageRows } from '../utils/rowLimit';
import { DEFAULT_QUICK_ACTIONS, getQuickActionTemplates, type QuickActionTemplate } from '../utils/quickActionTemplates';
export { DEFAULT_QUICK_ACTIONS, getQuickActionTemplates };
export type { QuickActionTemplate };

export interface HotkeyBinding {
  id: string;
  label: string;
  description: string;
  category: 'Редактор' | 'Вкладки' | 'Граф' | 'Общие';
  defaultKey: string;
}

export interface FormatterSettings {
  keywordCase: 'upper' | 'lower' | 'preserve';
  tabWidth: number;
  useTabs: boolean;
  expressionWidth: number;
  denseOperators: boolean;
  leadingCommas?: boolean;
}

export interface UiVisibilitySettings {
  showEditorToggleBtn?: boolean;
  showSnippets: boolean;
  showHistory: boolean;
  showDuckDbConfig?: boolean;
  duckDbMaxRows?: number;
  duckDbAllowUnsignedExtensions?: boolean;
  duckDbMemoryLimit?: string;
  duckDbTempDirectory?: string;
  duckDbExtensionDirectory?: string;
  duckDbThreads?: number;
  duckDbInitSql?: string;
  showClickhouseConfig?: boolean;
  clickhouseMaxRows?: number;
  showExcelExport?: boolean;
  showMermaidIntegration?: boolean;
  autoUpdateSchema?: boolean;
  showSearchSql?: boolean;
  showOpenFile: boolean;
  showWin1251Button?: boolean;
  showSaveFile: boolean;
  showFormatSql: boolean;
  showWrapSql?: boolean;
  showCompactSql?: boolean;
  showCopySql: boolean;
  showMaximizeButton: boolean;
  showLayoutDirection: boolean;
  showLineageFocus: boolean;
  showMiniMapButton: boolean;
  showThemeToggle: boolean;
  showExportButton: boolean;
  showGraphFooter: boolean;
  showSnippetSearch: boolean;
  showSnippetCategories: boolean;
  showSnippetFavorites: boolean;
  showSnippetCreateBtn: boolean;
  showHistorySearch: boolean;
  showHistoryManualSnapshot: boolean;
  showHistoryExport: boolean;
  showHistoryDiff: boolean;
  showExportPngBg: boolean;
  showExportPngTransparent: boolean;
  showExportSvgBg: boolean;
  showExportSvgTransparent: boolean;
  showExportJpeg: boolean;
  showExportJson: boolean;
  showExportXml: boolean;
  showExportMermaid: boolean;
  showExportDrawio: boolean;
  autocompleteOnType?: boolean;
  uiScale?: number;
  workspaceSyncPath?: string;
  /** Корневая папка дерева файлов (машинно-специфичный путь, как workspaceSyncPath). */
  fileTreeRoot?: string;
}

export const DEFAULT_FORMATTER_SETTINGS: FormatterSettings = {
  keywordCase: 'upper',
  tabWidth: 2,
  useTabs: false,
  expressionWidth: 120,
  denseOperators: false,
  leadingCommas: false,
};

export const DEFAULT_UI_VISIBILITY: UiVisibilitySettings = {
  showEditorToggleBtn: true,
  showSnippets: true,
  showHistory: true,
  showDuckDbConfig: true,
  duckDbMaxRows: 100,
  duckDbAllowUnsignedExtensions: false,
  duckDbMemoryLimit: '8GB',
  duckDbTempDirectory: './tmp',
  duckDbExtensionDirectory: './extensions',
  duckDbThreads: 0,
  duckDbInitSql: '',
  showClickhouseConfig: true,
  clickhouseMaxRows: 100,
  showExcelExport: true,
  showMermaidIntegration: true,
  autoUpdateSchema: true,
  showSearchSql: true,
  showOpenFile: true,
  showWin1251Button: true,
  showSaveFile: true,
  showFormatSql: true,
  showWrapSql: true,
  showCompactSql: true,
  showCopySql: true,
  showMaximizeButton: true,
  showLayoutDirection: true,
  showLineageFocus: true,
  showMiniMapButton: true,
  showThemeToggle: true,
  showExportButton: true,
  showGraphFooter: true,
  showSnippetSearch: true,
  showSnippetCategories: true,
  showSnippetFavorites: true,
  showSnippetCreateBtn: true,
  showHistorySearch: true,
  showHistoryManualSnapshot: true,
  showHistoryExport: true,
  showHistoryDiff: true,
  showExportPngBg: true,
  showExportPngTransparent: true,
  showExportSvgBg: true,
  showExportSvgTransparent: true,
  showExportJpeg: true,
  showExportJson: true,
  showExportXml: true,
  showExportMermaid: true,
  showExportDrawio: true,
  autocompleteOnType: false,
  uiScale: 100,
};

const FORMATTER_STORAGE_KEY = 'sql_visualizer_formatter_v1';
const UI_VISIBILITY_STORAGE_KEY = 'sql_visualizer_ui_visibility_v1';

export function getSavedFormatterSettings(): FormatterSettings {
  try {
    const saved = localStorage.getItem(FORMATTER_STORAGE_KEY);
    if (saved) {
      return { ...DEFAULT_FORMATTER_SETTINGS, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Failed to load formatter settings', e);
  }
  return DEFAULT_FORMATTER_SETTINGS;
}

export function getSavedUiVisibilitySettings(): UiVisibilitySettings {
  try {
    const saved = localStorage.getItem(UI_VISIBILITY_STORAGE_KEY) || localStorage.getItem('sql_visualizer_ui_visibility');
    if (saved) {
      return { ...DEFAULT_UI_VISIBILITY, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Failed to load UI visibility settings', e);
  }
  return DEFAULT_UI_VISIBILITY;
}

export const DEFAULT_HOTKEYS: HotkeyBinding[] = [
  {
    id: 'triggerAutocomplete',
    label: 'Вызвать автодополнение',
    description: 'Открыть список подсказок автодополнения под курсором',
    category: 'Редактор',
    defaultKey: 'Ctrl+Space'
  },
  {
    id: 'visualize',
    label: 'Визуализировать SQL (Visualize)',
    description: 'Запустить парсинг и построить граф выполнения',
    category: 'Редактор',
    defaultKey: 'Ctrl+Enter'
  },
  {
    id: 'openFile',
    label: 'Открыть SQL файл с диска',
    description: 'Загрузить файл .sql или .txt в редактор',
    category: 'Редактор',
    defaultKey: 'Ctrl+O'
  },
  {
    id: 'saveFile',
    label: 'Сохранить SQL в файл',
    description: 'Сохранить текущий запрос в файл .sql',
    category: 'Редактор',
    defaultKey: 'Ctrl+S'
  },
  {
    id: 'saveAsFile',
    label: 'Сохранить как...',
    description: 'Сохранить текущий запрос в новый файл .sql',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+S'
  },
  {
    id: 'copySql',
    label: 'Скопировать SQL в буфер',
    description: 'Скопировать текст запроса',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+C'
  },
  {
    id: 'commentBlock',
    label: 'Комментирование выделения (/* */)',
    description: 'Обернуть выделенный фрагмент в /* ... */ или раскомментировать его',
    category: 'Редактор',
    defaultKey: 'Ctrl+/'
  },
  {
    id: 'toggleWrap',
    label: 'Перенос строк в редакторе',
    description: 'Включить/выключить перенос длинных строк',
    category: 'Редактор',
    defaultKey: 'Alt+W'
  },
  {
    id: 'searchSql',
    label: 'Поиск в редакторе',
    description: 'Открыть панель поиска по тексту запроса',
    category: 'Редактор',
    defaultKey: 'Ctrl+F'
  },
  {
    id: 'replaceSql',
    label: 'Замена в редакторе',
    description: 'Открыть панель поиска и замены в редакторе',
    category: 'Редактор',
    defaultKey: 'Ctrl+H'
  },
  {
    id: 'formatSql',
    label: 'Форматировать SQL',
    description: 'Автоматическое форматирование запроса',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+F'
  },
  {
    id: 'compactSql',
    label: 'Формат в одну строку',
    description: 'Заменить переносы строк на пробелы и удалить двойные пробелы',
    category: 'Редактор',
    defaultKey: 'Ctrl+Alt+M'
  },
  {
    id: 'pasteAtEnd',
    label: 'Вставить буфер в конец выделенных строк',
    description: 'Вставить содержимое буфера обмена в конец каждой выделенной строки',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+V'
  },
  {
    id: 'pasteAtStart',
    label: 'Вставить буфер в начало выделенных строк',
    description: 'Вставить содержимое буфера обмена в начало каждой выделенной строки',
    category: 'Редактор',
    defaultKey: 'Ctrl+Alt+V'
  },
  {
    id: 'moveLinesUp',
    label: 'Переместить строки вверх',
    description: 'Переместить выделенные строки (или текущую строку) на одну позицию вверх',
    category: 'Редактор',
    defaultKey: 'Alt+Up'
  },
  {
    id: 'moveLinesDown',
    label: 'Переместить строки вниз',
    description: 'Переместить выделенные строки (или текущую строку) на одну позицию вниз',
    category: 'Редактор',
    defaultKey: 'Alt+Down'
  },
  {
    id: 'toUpperCase',
    label: 'Преобразовать в ВЕРХНИЙ регистр',
    description: 'Перевести выделенный текст или слово в верхний регистр',
    category: 'Редактор',
    defaultKey: 'Alt+Shift+U'
  },
  {
    id: 'toLowerCase',
    label: 'Преобразовать в нижний регистр',
    description: 'Перевести выделенный текст или слово в нижний регистр',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+L'
  },
  {
    id: 'quickActionsMenu',
    label: 'Меню быстрых действий',
    description: 'Вызвать меню быстрых действий под курсором в редакторе',
    category: 'Редактор',
    defaultKey: 'Ctrl+Q'
  },
  {
    id: 'openSnippets',
    label: 'Конструктор и шаблоны',
    description: 'Открыть окно готовых шаблонов кода',
    category: 'Редактор',
    defaultKey: 'Ctrl+K'
  },
  {
    id: 'saveAsSnippet',
    label: 'Сохранить вкладку как шаблон',
    description: 'Открыть форму нового шаблона, заполненную из активной вкладки (также ПКМ по вкладке)',
    category: 'Редактор',
    defaultKey: 'Ctrl+Shift+K'
  },
  {
    id: 'newTab',
    label: 'Новая вкладка',
    description: 'Создать пустую вкладку редактора',
    category: 'Редактор',
    defaultKey: 'Alt+N'
  },
  {
    id: 'closeTab',
    label: 'Закрыть вкладку',
    description: 'Закрыть активную вкладку (с подтверждением, если в файле есть несохранённые изменения)',
    category: 'Редактор',
    defaultKey: 'Alt+X'
  },
  {
    id: 'rerunLast',
    label: 'Выполнить последний запрос ещё раз',
    description: 'Повторить последний выполненный в этой вкладке запрос, независимо от текущего текста и выделения',
    category: 'Редактор',
    defaultKey: 'Alt+Enter'
  },
  {
    id: 'toggleMaximized',
    label: 'Полноэкранный режим редактора',
    description: 'Развернуть/свернуть редактор на весь экран',
    category: 'Редактор',
    defaultKey: 'Alt+F'
  },
  {
    id: 'toggleTheme',
    label: 'Переключить тему (Dark / Light)',
    description: 'Сменить темную и светлую тему интерфейса',
    category: 'Общие',
    defaultKey: 'Alt+T'
  },
  {
    id: 'openSettings',
    label: 'Открыть настройки',
    description: 'Открыть модальное окно настроек',
    category: 'Общие',
    defaultKey: 'Ctrl+,'
  },
  {
    id: 'toggleColumnStats',
    label: 'Графики: Статистика по столбцам',
    description: 'Открыть графики в режиме статистики по столбцам',
    category: 'Общие',
    defaultKey: 'Alt+Q'
  },
  {
    id: 'exportSettings',
    label: 'Экспорт настроек и данных (Workspace)',
    description: 'Экспортировать полное рабочее пространство (настройки, шаблоны, сессии) в JSON',
    category: 'Общие',
    defaultKey: 'Ctrl+Alt+S'
  },
  {
    id: 'importSettings',
    label: 'Импорт настроек и данных (Workspace)',
    description: 'Импортировать файл конфигурации рабочего пространства JSON',
    category: 'Общие',
    defaultKey: 'Ctrl+Alt+A'
  },
  {
    id: 'exportExcelReport',
    label: 'Сформировать Excel отчет',
    description: 'Сгенерировать и скачать стилизованный Excel-файл из текущих результатов запроса',
    category: 'Общие',
    defaultKey: 'Ctrl+Alt+E'
  },
  {
    id: 'exportResultsCopy',
    label: 'Копировать результаты в TSV',
    description: 'Копирование содержимого таблицы результатов в буфер обмена',
    category: 'Общие',
    defaultKey: 'Ctrl+Shift+E'
  },
  {
    id: 'refreshSchema',
    label: 'Обновить схему базы данных',
    description: 'Запустить повторное сканирование таблиц и метаданных активного подключения',
    category: 'Общие',
    defaultKey: 'Ctrl+R'
  },
  {
    id: 'escapeAction',
    label: 'Клавиша Esc (Отмена / Закрытие)',
    description: 'Отмена выполняющегося запроса, закрытие настроек и шаблонов',
    category: 'Общие',
    defaultKey: 'Esc'
  },
  {
    id: 'toggleMiniMap',
    label: 'Показать / скрыть миникарту',
    description: 'Включить навигатор-миникарту графа',
    category: 'Граф',
    defaultKey: 'Alt+M'
  },
  {
    id: 'exportGraph',
    label: 'Экспорт графа',
    description: 'Открыть меню экспорта в PNG, SVG, JSON, XML, Mermaid',
    category: 'Граф',
    defaultKey: 'Ctrl+E'
  },
  {
    id: 'openActionMenu',
    label: 'Открыть меню действий',
    description: 'Перейти на вкладку Меню действий (или переключить обратно)',
    category: 'Вкладки',
    defaultKey: 'Ctrl+`'
  },
  {
    id: 'tabSwitchModifier',
    label: 'Переключение вкладок (1–9)',
    description: 'Модификатор клавиш для быстрого перехода на вкладки от 1 до 9',
    category: 'Вкладки',
    defaultKey: 'Ctrl'
  }
];

const STORAGE_KEY = 'sql_visualizer_hotkeys_v1';

export function getSavedHotkeys(): Record<string, string> {
  const defaults: Record<string, string> = {};
  DEFAULT_HOTKEYS.forEach((h) => {
    defaults[h.id] = h.defaultKey;
  });
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      return { ...defaults, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Failed to load hotkeys', e);
  }
  return defaults;
}

export function resolveWorkspaceSyncFilePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().endsWith('.json')) {
    return trimmed;
  }
  const separator = trimmed.includes('\\') ? '\\' : '/';
  const cleanBase = trimmed.replace(/[\\/]+$/, '');
  return `${cleanBase}${separator}sql_visualizer_workspace_sync.json`;
}

export async function generateWorkspaceBundleObject(): Promise<{version: number, app: string, exportedAt: string, data: Record<string, unknown>}> {
  const backupData: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (
      key &&
      !key.toLowerCase().includes('vault') &&
      !key.toLowerCase().includes('secret') &&
      key !== 'sql_last_workspace_sync_time' &&
      key !== 'sql_is_importing_session'
    ) {
      const value = localStorage.getItem(key);
      if (value !== null) {
        try {
          backupData[key] = JSON.parse(value);
        } catch (_) {
          backupData[key] = value;
        }
      }
    }
  }

  try {
    await cleanupOldVersions();
    const versions = await getVersions();
    const limitedVersions = versions.slice(0, 500);
    backupData['sql_visualizer_version_history'] = limitedVersions;
  } catch (err) {
    console.warn('Failed to get IndexedDB versions for export:', err);
  }

  try {
    const snippets = await loadSnippetsFromDB();
    // «Корзина» шаблонов не экспортируется (файл настроек и файл синхронизации тоже)
    backupData['sql_visualizer_snippets'] = withoutTrash(snippets);
  } catch (err) {
    console.warn('Failed to get IndexedDB snippets for export:', err);
  }

  try {
    const sessionTabs = await getSessionTabs();
    if (sessionTabs) {
      backupData['sql_visualizer_tabs_session'] = sessionTabs;
    }
  } catch (err) {
    console.warn('Failed to get IndexedDB session tabs for export:', err);
  }

  return {
    version: 1,
    app: WORKSPACE_BUNDLE_APP,
    exportedAt: new Date().toISOString(),
    data: backupData
  };
}

export async function applyWorkspaceBundleSilently(
  dataObj: Record<string, unknown>,
  preservedOverrides?: Partial<UiVisibilitySettings>
): Promise<void> {
  // Ensure session key compatibility (if old key exists without _v2)
  if (dataObj['sql_visualizer_session'] && !dataObj['sql_visualizer_session_v2']) {
    dataObj['sql_visualizer_session_v2'] = dataObj['sql_visualizer_session'];
  }
  // Ensure UI visibility key compatibility (if old key exists without _v1)
  if (dataObj['sql_visualizer_ui_visibility'] && !dataObj[UI_VISIBILITY_STORAGE_KEY]) {
    dataObj[UI_VISIBILITY_STORAGE_KEY] = dataObj['sql_visualizer_ui_visibility'];
  }

  const existingPreservedSettings: Partial<UiVisibilitySettings> = preservedOverrides ? { ...preservedOverrides } : {};
  if (!preservedOverrides) {
    try {
      const rawUiVisibility = localStorage.getItem(UI_VISIBILITY_STORAGE_KEY) || localStorage.getItem('sql_visualizer_ui_visibility');
      if (rawUiVisibility) {
        const currentVis = JSON.parse(rawUiVisibility) as Partial<UiVisibilitySettings>;
        if (currentVis.duckDbMemoryLimit && currentVis.duckDbMemoryLimit !== '8GB') {
          existingPreservedSettings.duckDbMemoryLimit = currentVis.duckDbMemoryLimit;
        }
        if (currentVis.duckDbTempDirectory && currentVis.duckDbTempDirectory !== './tmp') {
          existingPreservedSettings.duckDbTempDirectory = currentVis.duckDbTempDirectory;
        }
        if (currentVis.duckDbExtensionDirectory && currentVis.duckDbExtensionDirectory !== './extensions') {
          existingPreservedSettings.duckDbExtensionDirectory = currentVis.duckDbExtensionDirectory;
        }
        if (currentVis.duckDbThreads !== undefined && Number(currentVis.duckDbThreads) !== 0) {
          existingPreservedSettings.duckDbThreads = Number(currentVis.duckDbThreads);
        }
        if (currentVis.duckDbInitSql && currentVis.duckDbInitSql.trim() !== '') {
          existingPreservedSettings.duckDbInitSql = currentVis.duckDbInitSql;
        }
        if (currentVis.workspaceSyncPath && currentVis.workspaceSyncPath.trim() !== '') {
          existingPreservedSettings.workspaceSyncPath = currentVis.workspaceSyncPath;
        }
        if (currentVis.fileTreeRoot && currentVis.fileTreeRoot.trim() !== '') {
          existingPreservedSettings.fileTreeRoot = currentVis.fileTreeRoot;
        }
        if (currentVis.uiScale !== undefined) {
          existingPreservedSettings.uiScale = currentVis.uiScale;
        }
      }
    } catch {
    }
  }

  if (Object.keys(existingPreservedSettings).length > 0) {
    const importedVisKey = dataObj[UI_VISIBILITY_STORAGE_KEY] ? UI_VISIBILITY_STORAGE_KEY : (dataObj['sql_visualizer_ui_visibility'] ? 'sql_visualizer_ui_visibility' : UI_VISIBILITY_STORAGE_KEY);
    let importedVisObj: Partial<UiVisibilitySettings> = {};
    if (dataObj[importedVisKey]) {
      try {
        importedVisObj = typeof dataObj[importedVisKey] === 'string'
          ? JSON.parse(dataObj[importedVisKey] as string)
          : (dataObj[importedVisKey] as Partial<UiVisibilitySettings>);
      } catch {
        importedVisObj = {};
      }
    }
    dataObj[importedVisKey] = {
      ...importedVisObj,
      ...existingPreservedSettings,
    };
  }

  for (const [key, value] of Object.entries(dataObj)) {
    if (key === 'sql_last_workspace_sync_time' || key === 'sql_is_importing_session') {
      continue;
    }
    if (key === 'sql_visualizer_version_history' || key === 'versionHistory') {
      if (Array.isArray(value)) {
        await importVersions(value as SqlVersionItem[]);
      }
    } else if (key === 'sql_visualizer_schema_cache_data' || key === 'schemaCache' || key === 'schemaCacheData') {
      if (Array.isArray(value)) {
        await importSchemaCacheEntries(value as SchemaCacheEntry[]);
      }
    } else if (key === 'sql_visualizer_snippets' || key === 'snippets') {
      if (Array.isArray(value)) {
        await saveSnippetsToDB(value as Snippet[]);
      }
    } else if (key === 'sql_visualizer_tabs_session' || key === 'tabsSession') {
      if (Array.isArray(value)) {
        await saveSessionTabs(value as EditorTab[]);
      }
    } else if (typeof value === 'string') {
      localStorage.setItem(key, value);
    } else if (value !== null && typeof value === 'object') {
      localStorage.setItem(key, JSON.stringify(value));
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      localStorage.setItem(key, JSON.stringify(value));
    }
  }
}

export async function exportWorkspaceSettings(): Promise<void> {
  try {
    // First, trigger immediate session save so current in-memory tabs and state are saved
    await new Promise<void>((resolve) => {
      window.dispatchEvent(new CustomEvent('sql_save_session_now', { detail: { onComplete: resolve } }));
    });

    const workspaceBundle = await generateWorkspaceBundleObject();

    const blob = new Blob([JSON.stringify(workspaceBundle, null, 2)], { type: 'application/json' });
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadFileWithFallback(blob, `sql_visualizer_workspace_${dateStr}.json`);
  } catch (e) {
    console.error('Failed to export workspace', e);
    alert(t('Ошибка при экспорте данных'));
  }
}

export async function importWorkspaceSettings(file: File, onBeforeImport?: () => Promise<void>): Promise<void> {
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const content = e.target?.result as string;
      const parsed = JSON.parse(content);
      // Только пакет настроек: любой другой JSON (шаблоны, история версий) не должен очищать localStorage
      if (!isWorkspaceBundle(parsed)) {
        alert(t('Файл не является пакетом настроек QueryAST Lens. Настройки не изменены.'));
        return;
      }

      const dataObj: Record<string, unknown> = parsed.data;

      // Extract existing explicitly configured (non-default) DuckDB engine settings before clearing localStorage
      let existingDuckDbSettings: Partial<UiVisibilitySettings> = {};
      try {
        const rawUiVisibility = localStorage.getItem(UI_VISIBILITY_STORAGE_KEY) || localStorage.getItem('sql_visualizer_ui_visibility');
        if (rawUiVisibility) {
          const currentVis = JSON.parse(rawUiVisibility) as Partial<UiVisibilitySettings>;
          // Only preserve if explicitly set to a non-default value by the user
          if (currentVis.duckDbMemoryLimit && currentVis.duckDbMemoryLimit !== '8GB') {
            existingDuckDbSettings.duckDbMemoryLimit = currentVis.duckDbMemoryLimit;
          }
          if (currentVis.duckDbTempDirectory && currentVis.duckDbTempDirectory !== './tmp') {
            existingDuckDbSettings.duckDbTempDirectory = currentVis.duckDbTempDirectory;
          }
          if (currentVis.duckDbExtensionDirectory && currentVis.duckDbExtensionDirectory !== './extensions') {
            existingDuckDbSettings.duckDbExtensionDirectory = currentVis.duckDbExtensionDirectory;
          }
          if (currentVis.duckDbThreads !== undefined && Number(currentVis.duckDbThreads) !== 0) {
            existingDuckDbSettings.duckDbThreads = Number(currentVis.duckDbThreads);
          }
          if (currentVis.duckDbInitSql && currentVis.duckDbInitSql.trim() !== '') {
            existingDuckDbSettings.duckDbInitSql = currentVis.duckDbInitSql;
          }
          if (currentVis.workspaceSyncPath) {
            existingDuckDbSettings.workspaceSyncPath = currentVis.workspaceSyncPath;
          }
          if (currentVis.fileTreeRoot) {
            existingDuckDbSettings.fileTreeRoot = currentVis.fileTreeRoot;
          }
          if (currentVis.uiScale !== undefined) {
            existingDuckDbSettings.uiScale = currentVis.uiScale;
          }
        }
      } catch {
      }

      // Ensure session key compatibility (if old key exists without _v2)
      if (dataObj['sql_visualizer_session'] && !dataObj['sql_visualizer_session_v2']) {
        dataObj['sql_visualizer_session_v2'] = dataObj['sql_visualizer_session'];
      }

      // Disconnect from database to free locks in backend before replacing settings
      if (onBeforeImport) {
        await onBeforeImport();
      }

      // Clear existing local storage so obsolete keys from before the import are removed
      localStorage.clear();

      await applyWorkspaceBundleSilently(dataObj, existingDuckDbSettings);

      // Set the sync time to now so that auto-import doesn't immediately overwrite the manual import
      localStorage.setItem('sql_last_workspace_sync_time', new Date().toISOString());

      // Mark session import flag so App.tsx unload listener doesn't overwrite imported session on page reload
      sessionStorage.setItem('sql_is_importing_session', 'true');

      alert(t('Успешно импортировано рабочее пространство! Страница перезагружается...'));
      window.location.reload();
    } catch (err) {
      console.error('Failed to import workspace', err);
      alert(t('Ошибка при импорте. Проверьте формат JSON файла.'));
    }
  };
  reader.readAsText(file);
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: 'dark' | 'light';
  hotkeys: Record<string, string>;
  onUpdateHotkeys: (newHotkeys: Record<string, string>) => void;
  formatterSettings: FormatterSettings;
  onUpdateFormatterSettings: (newSettings: FormatterSettings) => void;
  uiVisibility: UiVisibilitySettings;
  onUpdateUiVisibility: (newSettings: UiVisibilitySettings) => void;
  onBeforeImport?: () => Promise<void>;
  mcp?: { enabled: boolean; pending: boolean; set: (enabled: boolean) => Promise<void> };
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  theme,
  hotkeys,
  onUpdateHotkeys,
  formatterSettings,
  onUpdateFormatterSettings,
  uiVisibility,
  onUpdateUiVisibility,
  onBeforeImport,
  mcp,
}) => {
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'formatter' | 'ui' | 'hotkeys' | 'excel'>('ui');
  const [listeningActionId, setListeningActionId] = useState<string | null>(null);
  // Действие, с которым конфликтует только что введённое сочетание: { записываемое действие, занявшее его }
  const [hotkeyConflict, setHotkeyConflict] = useState<{ actionId: string; withId: string } | null>(null);

  const [excelSettings, setExcelSettings] = useState<ExcelSettings>(getSavedExcelSettings);

  const updateExcel = (partial: Partial<ExcelSettings>) => {
    const updated = { ...excelSettings, ...partial };
    setExcelSettings(updated);
    saveExcelSettings(updated);
  };

  const handleResetExcel = () => {
    const defaultSet = resetExcelSettings();
    setExcelSettings(defaultSet);
  };

  const [templates, setTemplates] = useState<AutocompleteTemplate[]>(getCustomAutocompleteTemplates);
  const [newKeyword, setNewKeyword] = useState<string>('');
  const [newInsertion, setNewInsertion] = useState<string>('');
  const [newDesc, setNewDesc] = useState<string>('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editKeyword, setEditKeyword] = useState<string>('');
  const [editInsertion, setEditInsertion] = useState<string>('');
  const [editDesc, setEditDesc] = useState<string>('');

  const [quickActions, setQuickActions] = useState<QuickActionTemplate[]>(getQuickActionTemplates);
  const [newQaName, setNewQaName] = useState<string>('');
  const [newQaTemplate, setNewQaTemplate] = useState<string>('');
  const [editingQaId, setEditingQaId] = useState<string | null>(null);
  const [editQaName, setEditQaName] = useState<string>('');
  const [editQaTemplate, setEditQaTemplate] = useState<string>('');

  const saveQuickActionsToStorage = (newActions: QuickActionTemplate[]) => {
    setQuickActions(newActions);
    localStorage.setItem('sql_quick_action_templates', JSON.stringify(newActions));
    window.dispatchEvent(new Event('sql_quick_actions_updated'));
  };

  const handleAddQuickAction = () => {
    if (!newQaName.trim() || !newQaTemplate.trim()) return;
    const newQa: QuickActionTemplate = {
      id: `qa-${Date.now()}`,
      name: newQaName.trim(),
      template: newQaTemplate.trim(),
    };
    const updated = [...quickActions, newQa];
    saveQuickActionsToStorage(updated);
    setNewQaName('');
    setNewQaTemplate('');
  };

  const handleDeleteQuickAction = (id: string) => {
    const updated = quickActions.filter(q => q.id !== id);
    saveQuickActionsToStorage(updated);
  };

  const handleResetQuickActions = () => {
    saveQuickActionsToStorage(DEFAULT_QUICK_ACTIONS);
  };

  const handleStartEditQuickAction = (qa: QuickActionTemplate) => {
    setEditingQaId(qa.id);
    setEditQaName(qa.name);
    setEditQaTemplate(qa.template);
  };

  const handleSaveEditQuickAction = () => {
    if (!editingQaId) return;
    const updated = quickActions.map(q => q.id === editingQaId ? {
      ...q,
      name: editQaName.trim() || q.name,
      template: editQaTemplate.trim() || q.template
    } : q);
    saveQuickActionsToStorage(updated);
    setEditingQaId(null);
  };

  const saveTemplatesToStorage = (newTpls: AutocompleteTemplate[]) => {
    setTemplates(newTpls);
    localStorage.setItem('sql_custom_autocomplete_templates', JSON.stringify(newTpls));
    window.dispatchEvent(new Event('sql_templates_updated'));
  };

  const handleAddTemplate = () => {
    if (!newKeyword.trim()) return;
    const kw = newKeyword.trim().toUpperCase();
    const newTpl: AutocompleteTemplate = {
      id: `tpl-${Date.now()}`,
      keyword: kw,
      insertion: newInsertion.trim() || `${kw} `,
      description: newDesc.trim() || undefined,
    };
    const updated = [...templates, newTpl];
    saveTemplatesToStorage(updated);
    setNewKeyword('');
    setNewInsertion('');
    setNewDesc('');
  };

  const handleDeleteTemplate = (id: string) => {
    const updated = templates.filter(t => t.id !== id);
    saveTemplatesToStorage(updated);
  };

  const handleStartEditTemplate = (tpl: AutocompleteTemplate) => {
    setEditingId(tpl.id);
    setEditKeyword(tpl.keyword);
    setEditInsertion(tpl.insertion || '');
    setEditDesc(tpl.description || '');
  };

  const handleSaveEditTemplate = () => {
    if (!editingId || !editKeyword.trim()) return;
    const kw = editKeyword.trim().toUpperCase();
    const updated = templates.map(t => {
      if (t.id === editingId) {
        return {
          ...t,
          keyword: kw,
          insertion: editInsertion.trim() || `${kw} `,
          description: editDesc.trim() || undefined,
        };
      }
      return t;
    });
    saveTemplatesToStorage(updated);
    setEditingId(null);
  };

  const handleResetTemplatesToDefault = () => {
    saveTemplatesToStorage(DEFAULT_AUTOCOMPLETE_TEMPLATES);
  };

  useEffect(() => {
    if (!listeningActionId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }

      // Esc отменяет запись сочетания и само не записывается
      if (e.code === 'Escape' || e.key === 'Escape') {
        setHotkeyConflict(null);
        setListeningActionId(null);
        return;
      }

      const combo = buildComboString(e);

      const conflictWith = findHotkeyConflict(DEFAULT_HOTKEYS, hotkeys, listeningActionId, combo);
      if (conflictWith) {
        setHotkeyConflict({ actionId: listeningActionId, withId: conflictWith });
        setListeningActionId(null);
        return;
      }
      setHotkeyConflict(null);

      const updated = { ...hotkeys, [listeningActionId]: combo };
      onUpdateHotkeys(updated);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      setListeningActionId(null);
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [listeningActionId, hotkeys, onUpdateHotkeys]);

  if (!isOpen) return null;

  const handleResetDefaults = () => {
    if (activeTab === 'formatter') {
      onUpdateFormatterSettings(DEFAULT_FORMATTER_SETTINGS);
      localStorage.setItem(FORMATTER_STORAGE_KEY, JSON.stringify(DEFAULT_FORMATTER_SETTINGS));
    } else if (activeTab === 'ui') {
      onUpdateUiVisibility(DEFAULT_UI_VISIBILITY);
      localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(DEFAULT_UI_VISIBILITY));
    } else {
      const defaults: Record<string, string> = {};
      DEFAULT_HOTKEYS.forEach((h) => {
        defaults[h.id] = h.defaultKey;
      });
      onUpdateHotkeys(defaults);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults));
      setListeningActionId(null);
      setHotkeyConflict(null);
    }
  };

  const handleExportLocalStorage = async () => {
    await exportWorkspaceSettings();
  };

  const handleImportLocalStorage = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    importWorkspaceSettings(file, onBeforeImport);
    event.target.value = '';
  };

  const updateFormatter = (partial: Partial<FormatterSettings>) => {
    const updated = { ...formatterSettings, ...partial };
    onUpdateFormatterSettings(updated);
    localStorage.setItem(FORMATTER_STORAGE_KEY, JSON.stringify(updated));
  };

  const toggleUiElement = (key: keyof UiVisibilitySettings) => {
    const updated = { ...uiVisibility, [key]: !uiVisibility[key] };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateDuckDbMaxRows = (val: number) => {
    const updated = { ...uiVisibility, duckDbMaxRows: clampPageRows(val) };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateDuckDbSettings = (partial: Partial<UiVisibilitySettings>) => {
    const updated = { ...uiVisibility, ...partial };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateClickhouseMaxRows = (val: number) => {
    const updated = { ...uiVisibility, clickhouseMaxRows: clampPageRows(val) };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateUiScale = (val: number) => {
    const updated = { ...uiVisibility, uiScale: val };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateWorkspaceSyncPath = (val: string) => {
    const updated = { ...uiVisibility, workspaceSyncPath: val };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const updateFileTreeRoot = (val: string) => {
    const updated = { ...uiVisibility, fileTreeRoot: val };
    onUpdateUiVisibility(updated);
    localStorage.setItem(UI_VISIBILITY_STORAGE_KEY, JSON.stringify(updated));
  };

  const categories: ('Редактор' | 'Вкладки' | 'Граф' | 'Общие')[] = ['Редактор', 'Вкладки', 'Граф', 'Общие'];

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 p-3 sm:p-4 flex items-center justify-center animate-in fade-in duration-200">
      <div
        style={{
          width: 'calc(min(735px, 78vw) / var(--zoom-scale, 1))',
          height: 'calc(85vh / var(--zoom-scale, 1))',
          maxWidth: 'calc(96vw / var(--zoom-scale, 1))',
          maxHeight: 'calc(95vh / var(--zoom-scale, 1))',
        }}
        className={`border rounded-xl flex flex-col shadow-2xl overflow-hidden transition-colors max-md:w-[94vw]! ${
          theme === 'dark'
            ? 'bg-slate-850 border-slate-700 text-slate-200'
            : 'bg-white border-slate-300 text-slate-800'
        }`}
      >
        <div
          className={`flex items-center justify-between px-5 py-3 border-b shrink-0 ${
            theme === 'dark' ? 'bg-slate-800 border-slate-700' : 'bg-slate-100 border-slate-200'
          }`}
        >
          <div className="flex items-center gap-3 max-md:min-w-0 max-md:flex-1">
            <Settings className="w-5 h-5 text-blue-500 shrink-0" />
            <div className={`flex flex-wrap gap-1 p-1 rounded-lg border transition-colors narrow-scroll-x max-md:min-w-0 ${
              theme === 'dark'
                ? 'bg-slate-900/40 border-slate-700/50'
                : 'bg-slate-200/80 border-slate-300'
            }`}>
              <button
                onClick={() => setActiveTab('ui')}
                title={t('Элементы UI')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold transition-all ${
                  activeTab === 'ui'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : theme === 'dark'
                      ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-slate-300/60'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span className="max-md:hidden">{t('Элементы UI')}</span>
              </button>
              <button
                onClick={() => setActiveTab('formatter')}
                title={t('Форматы')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold transition-all ${
                  activeTab === 'formatter'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : theme === 'dark'
                      ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-slate-300/60'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" />
                <span className="max-md:hidden">{t('Форматы')}</span>
              </button>
              <button
                onClick={() => setActiveTab('hotkeys')}
                title={t('Hotkeys')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold transition-all ${
                  activeTab === 'hotkeys'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : theme === 'dark'
                      ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                      : 'text-slate-700 hover:text-slate-900 hover:bg-slate-300/60'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span className="max-md:hidden">{t('Hotkeys')}</span>
              </button>
              {uiVisibility.showExcelExport !== false && (
                <button
                  onClick={() => setActiveTab('excel')}
                  title={t('Excel')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-bold transition-all ${
                    activeTab === 'excel'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : theme === 'dark'
                        ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                        : 'text-slate-700 hover:text-slate-900 hover:bg-slate-300/60'
                  }`}
                >
                  <FileSpreadsheet className={`w-3.5 h-3.5 ${activeTab === 'excel' ? 'text-white' : 'text-emerald-500'}`} />
                  <span className="max-md:hidden">{t('Excel')}</span>
                </button>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className={`p-1 rounded-md transition-colors ${
              theme === 'dark'
                ? 'hover:bg-slate-700 text-slate-400 hover:text-slate-200'
                : 'hover:bg-slate-200 text-slate-500 hover:text-slate-800'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 p-5 overflow-y-auto space-y-6">
          {activeTab === 'ui' ? (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className={`flex items-center justify-between border-b pb-1 ${
                  theme === 'dark' ? 'border-slate-700/50' : 'border-slate-300'
                }`}>
                  <h3 className={`text-xs uppercase font-bold tracking-wider ${
                    theme === 'dark' ? 'text-slate-400' : 'text-slate-900'
                  }`}>
                    {t('Панель редактора SQL (слева)')}
                  </h3>
                  <button
                    onClick={handleResetDefaults}
                    className={`flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded border transition-colors ${
                      theme === 'dark'
                        ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                        : 'bg-slate-100 border-slate-300 text-slate-900 font-bold hover:bg-slate-200 hover:text-slate-950'
                    }`}
                    title={t('Сбросить параметры к исходным значениям')}
                  >
                    <RotateCcw className="w-3 h-3 text-amber-500" />
                    <span>{t('Сбросить')}</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { key: 'showDuckDbConfig', label: 'Интеграция DuckDB', desc: 'Кнопки подключения и выполнения кода' },
                    { key: 'showClickhouseConfig', label: 'Интеграция Clickhouse (http/https)', desc: 'Кнопки подключения и выполнения Clickhouse HTTP(S) запросов' },
                    { key: 'showExcelExport', label: 'Генерация Excel отчетов', desc: 'Экспорт результатов в Excel (.xlsx) и настройки форматирования' },
                    { key: 'showMermaidIntegration', label: 'Интеграция Markdown и Mermaid', desc: 'Предпросмотр Markdown, визуализация Mermaid диаграмм и палитра цветов в редакторе' },
                    { key: 'autoUpdateSchema', label: 'Автообновление схемы базы', desc: 'Обновлять дерево схемы при изменении структуры БД (не применяется последовательно и параллельно)' },
                    { key: 'autocompleteOnType', label: 'Автокомплит при наборе текста', desc: 'Автоматически показывать подсказки при вводе каждого символа' },
                    { key: 'showEditorToggleBtn', label: 'Кнопка «Скрыть редактор»', desc: 'Кнопка скрытия левой панели' },
                    { key: 'showSearchSql', label: 'Кнопка «Поиск»', desc: 'Поиск и замена текста в редакторе (Ctrl+F)' },
                    { key: 'showOpenFile', label: 'Открыть файл (.sql)', desc: 'Загрузка файла с диска' },
                    { key: 'showWin1251Button', label: 'Кнопка «Win-1251»', desc: 'Открытие файла в кодировке Windows-1251' },
                    { key: 'showSaveFile', label: 'Сохранить файл (.sql)', desc: 'Скачивание текущего SQL' },
                    { key: 'showSnippets', label: 'Шаблоны и Конструктор', desc: 'Библиотека готовых фрагментов' },
                    { key: 'showHistory', label: 'История версий', desc: 'История снимков и автосохранений' },
                    { key: 'showMaximizeButton', label: 'Кнопки «Развернуть»', desc: 'Скрывает кнопки Graph и Editor' },
                    { key: 'showFormatSql', label: 'Кнопка «Формат»', desc: 'Авто-форматирование SQL' },
                    { key: 'showWrapSql', label: 'Кнопка «Перенос»', desc: 'Перенос строки' },
                    { key: 'showCompactSql', label: 'Кнопка «Формат в одну строку»', desc: 'Замена переносов строк на пробелы' },
                    { key: 'showCopySql', label: 'Кнопка «Copy SQL»', desc: 'Копирование текста в буфер обмена' },
                  ].map((item) => {
                    const isChecked = Boolean(uiVisibility[item.key as keyof UiVisibilitySettings]);
                    return (
                      <div
                        key={item.key}
                        className={`p-2.5 rounded-lg border transition-all ${
                          isChecked
                            ? theme === 'dark'
                              ? 'bg-slate-800/80 border-blue-500/50 text-slate-100'
                              : 'bg-blue-50/60 border-blue-300 text-slate-900'
                            : theme === 'dark'
                              ? 'bg-slate-850/40 border-slate-700/50 text-slate-400 opacity-60'
                              : 'bg-slate-50 border-slate-200 text-slate-500 opacity-60'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            id={`toggle-${item.key}`}
                            checked={isChecked}
                            onChange={() => toggleUiElement(item.key as keyof UiVisibilitySettings)}
                            className="mt-0.5 rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0 cursor-pointer"
                          />
                          <div className="flex-1 min-w-0">
                            <label htmlFor={`toggle-${item.key}`} className="cursor-pointer select-none block">
                              <div className="text-xs font-semibold">{t(item.label)}</div>
                              <div className="text-[10px] opacity-75 mb-1">{t(item.desc)}</div>
                            </label>
                            {item.key === 'showDuckDbConfig' && isChecked && (
                              <div className="mt-2.5 pt-2 border-t border-slate-700/40 space-y-2 text-[11px]" onClick={e => e.stopPropagation()}>
                                <div className="flex items-center gap-2">
                                  <span className="opacity-80 shrink-0">{t('Макс. строк:')}</span>
                                  <input 
                                    type="number" 
                                    min="1" 
                                    max={MAX_PAGE_ROWS}
                                    step="10"
                                    value={clampPageRows(uiVisibility.duckDbMaxRows)} 
                                    onChange={e => {
                                      const val = parseInt(e.target.value);
                                      if (!isNaN(val) && val > 0) updateDuckDbMaxRows(val);
                                    }}
                                    className={`w-20 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                  />
                                </div>

                                <label className="flex items-center gap-2 cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={uiVisibility.duckDbAllowUnsignedExtensions ?? false}
                                    onChange={e => updateDuckDbSettings({ duckDbAllowUnsignedExtensions: e.target.checked })}
                                    className="rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
                                  />
                                  <span>allow_unsigned_extensions</span>
                                </label>

                                <div className="grid grid-cols-1 gap-1.5 pt-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="opacity-80 shrink-0">{t('Лимит памяти:')}</span>
                                    <input 
                                      type="text" 
                                      placeholder="8GB"
                                      value={uiVisibility.duckDbMemoryLimit ?? '8GB'} 
                                      onChange={e => updateDuckDbSettings({ duckDbMemoryLimit: e.target.value })}
                                      className={`w-28 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                    />
                                  </div>

                                  <div className="flex items-center justify-between gap-2">
                                    <span className="opacity-80 shrink-0">{t('Временные файлы:')}</span>
                                    <input 
                                      type="text" 
                                      placeholder="./tmp"
                                      value={uiVisibility.duckDbTempDirectory ?? './tmp'} 
                                      onChange={e => updateDuckDbSettings({ duckDbTempDirectory: e.target.value })}
                                      className={`w-28 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                    />
                                  </div>

                                  <div className="flex items-center justify-between gap-2">
                                    <span className="opacity-80 shrink-0">{t('Каталог расширений:')}</span>
                                    <input 
                                      type="text" 
                                      placeholder="./extensions"
                                      value={uiVisibility.duckDbExtensionDirectory ?? './extensions'} 
                                      onChange={e => updateDuckDbSettings({ duckDbExtensionDirectory: e.target.value })}
                                      className={`w-28 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                    />
                                  </div>

                                  <div className="flex items-center justify-between gap-2">
                                    <span className="opacity-80 shrink-0">{t('Потоки (0 = авто):')}</span>
                                    <input 
                                      type="number" 
                                      min="0"
                                      max="128"
                                      value={uiVisibility.duckDbThreads ?? 0} 
                                      onChange={e => updateDuckDbSettings({ duckDbThreads: parseInt(e.target.value) || 0 })}
                                      className={`w-28 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                    />
                                  </div>

                                  <div className="flex items-center justify-between gap-2">
                                    <span className="opacity-80 shrink-0">{t('Скрипт Init SQL:')}</span>
                                    <input
                                      type="text"
                                      value={uiVisibility.duckDbInitSql ?? ''}
                                      onChange={e => updateDuckDbSettings({ duckDbInitSql: e.target.value })}
                                      placeholder={t("напр. LOAD 'spatial';")}
                                      className={`w-28 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                            {item.key === 'showClickhouseConfig' && isChecked && (
                              <div className="mt-2 flex items-center gap-2" onClick={e => e.stopPropagation()}>
                                <span className="text-[10px]">{t('Макс. строк:')}</span>
                                <input 
                                  type="number" 
                                  min="1" 
                                  max={MAX_PAGE_ROWS}
                                  step="10"
                                  value={clampPageRows(uiVisibility.clickhouseMaxRows)} 
                                  onChange={e => {
                                    const val = parseInt(e.target.value);
                                    if (!isNaN(val) && val > 0) updateClickhouseMaxRows(val);
                                  }}
                                  className={`w-16 px-1.5 py-0.5 text-xs rounded border outline-none ${theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-800'}`}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                  theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                }`}>
                  {t('Панель графа и холста (справа)')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { key: 'showLayoutDirection', label: 'Переключатель Layout', desc: 'Ориентация Left-Right / Top-Bottom' },
                    { key: 'showLineageFocus', label: 'Кнопка Lineage Focus', desc: 'Подсветка связей выделенного узла' },
                    { key: 'showMiniMapButton', label: 'Кнопка Миникарты', desc: 'Переключатель видимости миникарты' },
                    { key: 'showThemeToggle', label: 'Переключатель темы', desc: 'Смена Dark / Light темы' },
                    { key: 'showExportButton', label: 'Кнопка «Export» графа', desc: 'Экспорт схемы в PNG, SVG, JSON' },
                    { key: 'showGraphFooter', label: 'Подвал графа (Детали узлов)', desc: 'Нижняя панель информации о выбранном узле' },
                  ].map((item) => {
                    const isChecked = Boolean(uiVisibility[item.key as keyof UiVisibilitySettings]);
                    return (
                      <label
                        key={item.key}
                        className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer transition-all ${
                          isChecked
                            ? theme === 'dark'
                              ? 'bg-slate-800/80 border-blue-500/50 text-slate-100'
                              : 'bg-blue-50/60 border-blue-300 text-slate-900'
                            : theme === 'dark'
                              ? 'bg-slate-850/40 border-slate-700/50 text-slate-400 opacity-60'
                              : 'bg-slate-50 border-slate-200 text-slate-500 opacity-60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleUiElement(item.key as keyof UiVisibilitySettings)}
                          className="mt-0.5 rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0"
                        />
                        <div>
                          <div className="text-xs font-semibold">{t(item.label)}</div>
                          <div className="text-[10px] opacity-75">{t(item.desc)}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                  theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                }`}>
                  {t('Библиотека шаблонов (Окно)')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { key: 'showSnippetSearch', label: 'Поиск по шаблонам', desc: 'Поле глобального поиска шаблонов' },
                    { key: 'showSnippetCategories', label: 'Категории шаблонов', desc: 'Вкладки диалектов и разделов' },
                    { key: 'showSnippetFavorites', label: 'Избранное', desc: 'Возможность отмечать шаблоны звездочкой' },
                    { key: 'showSnippetCreateBtn', label: 'Конструктор шаблонов', desc: 'Кнопка и форма «+ Создать шаблон»' },
                  ].map((item) => {
                    const isChecked = Boolean(uiVisibility[item.key as keyof UiVisibilitySettings]);
                    return (
                      <label
                        key={item.key}
                        className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer transition-all ${
                          isChecked
                            ? theme === 'dark'
                              ? 'bg-slate-800/80 border-blue-500/50 text-slate-100'
                              : 'bg-blue-50/60 border-blue-300 text-slate-900'
                            : theme === 'dark'
                              ? 'bg-slate-850/40 border-slate-700/50 text-slate-400 opacity-60'
                              : 'bg-slate-50 border-slate-200 text-slate-500 opacity-60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleUiElement(item.key as keyof UiVisibilitySettings)}
                          className="mt-0.5 rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0"
                        />
                        <div>
                          <div className="text-xs font-semibold">{t(item.label)}</div>
                          <div className="text-[10px] opacity-75">{t(item.desc)}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                  theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                }`}>
                  {t('История версий (Окно)')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { key: 'showHistorySearch', label: 'Поиск по истории', desc: 'Строка поиска по прошлым версиям' },
                    { key: 'showHistoryManualSnapshot', label: 'Ручной снимок', desc: 'Поле ввода и кнопка «+ Снимок»' },
                    { key: 'showHistoryExport', label: 'Экспорт истории', desc: 'Кнопка сохранения всех снимков в JSON' },
                    { key: 'showHistoryDiff', label: 'Сравнение кодов (Diff)', desc: 'Переключатель просмотра изменений' },
                  ].map((item) => {
                    const isChecked = Boolean(uiVisibility[item.key as keyof UiVisibilitySettings]);
                    return (
                      <label
                        key={item.key}
                        className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer transition-all ${
                          isChecked
                            ? theme === 'dark'
                              ? 'bg-slate-800/80 border-blue-500/50 text-slate-100'
                              : 'bg-blue-50/60 border-blue-300 text-slate-900'
                            : theme === 'dark'
                              ? 'bg-slate-850/40 border-slate-700/50 text-slate-400 opacity-60'
                              : 'bg-slate-50 border-slate-200 text-slate-500 opacity-60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleUiElement(item.key as keyof UiVisibilitySettings)}
                          className="mt-0.5 rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0"
                        />
                        <div>
                          <div className="text-xs font-semibold">{t(item.label)}</div>
                          <div className="text-[10px] opacity-75">{t(item.desc)}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3">
                <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                  theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                }`}>
                  {t('Меню Экспорта (Кнопка Export)')}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    { key: 'showExportPngBg', label: 'PNG с фоном', desc: 'Растровая картинка с фоном темы' },
                    { key: 'showExportPngTransparent', label: 'PNG прозрачный', desc: 'Растровая картинка без фона' },
                    { key: 'showExportSvgBg', label: 'SVG с фоном', desc: 'Векторная картинка с фоном темы' },
                    { key: 'showExportSvgTransparent', label: 'SVG прозрачный', desc: 'Векторная картинка без фона' },
                    { key: 'showExportJpeg', label: 'JPEG с фоном', desc: 'Растровая картинка с фоном темы (JPEG)' },
                    { key: 'showExportJson', label: 'JSON Data', desc: 'Экспорт схемы в JSON формат' },
                    { key: 'showExportXml', label: 'XML Schema', desc: 'Экспорт схемы в XML формат' },
                    { key: 'showExportMermaid', label: 'Mermaid', desc: 'Экспорт графа в формат Mermaid' },
                    { key: 'showExportDrawio', label: 'Draw.io', desc: 'Экспорт графа для Draw.io (.drawio.xml)' },
                  ].map((item) => {
                    const isChecked = Boolean(uiVisibility[item.key as keyof UiVisibilitySettings]);
                    return (
                      <label
                        key={item.key}
                        className={`flex items-start gap-3 p-2.5 rounded-lg border cursor-pointer transition-all ${
                          isChecked
                            ? theme === 'dark'
                              ? 'bg-slate-800/80 border-blue-500/50 text-slate-100'
                              : 'bg-blue-50/60 border-blue-300 text-slate-900'
                            : theme === 'dark'
                              ? 'bg-slate-850/40 border-slate-700/50 text-slate-400 opacity-60'
                              : 'bg-slate-50 border-slate-200 text-slate-500 opacity-60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleUiElement(item.key as keyof UiVisibilitySettings)}
                          className="mt-0.5 rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0"
                        />
                        <div>
                          <div className="text-xs font-semibold">{t(item.label)}</div>
                          <div className="text-[10px] opacity-75">{t(item.desc)}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col md:grid md:grid-cols-[1fr_auto] gap-4 items-start md:items-stretch pt-1">
                <div className="flex flex-col gap-3 w-full">
                  <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                    theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                  }`}>
                    {t('Масштаб интерфейса (Zoom)')}
                  </h3>
                  <div className={`p-2.5 rounded-lg border flex items-center min-h-[46px] flex-1 ${
                    theme === 'dark' ? 'bg-slate-800/60 border-slate-700' : 'bg-slate-50 border-slate-200'
                  }`}>
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 w-full">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[70, 80, 90, 100, 110, 125, 150].map((scaleVal) => (
                          <button
                            key={scaleVal}
                            onClick={() => updateUiScale(scaleVal)}
                            className={`px-2 py-1 text-xs rounded border transition-all ${
                              (uiVisibility.uiScale ?? 100) === scaleVal
                                ? 'bg-blue-600 border-blue-500 text-white font-bold shadow-2xs'
                                : theme === 'dark'
                                ? 'bg-slate-900/60 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-white'
                                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                            }`}
                          >
                            {scaleVal}%
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        {(uiVisibility.uiScale ?? 100) !== 100 && (
                          <button
                            onClick={() => updateUiScale(100)}
                            className={`text-[10px] px-2 py-1 rounded border transition-colors ${
                              theme === 'dark' ? 'bg-slate-700 border-slate-600 text-slate-300 hover:text-white' : 'bg-slate-200 border-slate-300 text-slate-700 hover:text-black'
                            }`}
                          >
                            {t('Сбросить (100%)')}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-3 w-full md:min-w-[140px]">
                  <h3 className={`text-xs uppercase font-bold tracking-wider border-b pb-1 ${
                    theme === 'dark' ? 'text-slate-400 border-slate-700/50' : 'text-slate-900 border-slate-300'
                  }`}>
                    {t('Язык (Language)')}
                  </h3>
                  <div className={`p-2.5 rounded-lg border flex items-center justify-center min-h-[46px] flex-1 ${
                    theme === 'dark' ? 'bg-slate-800/60 border-slate-700' : 'bg-slate-50 border-slate-200'
                  }`}>
                    <div className="flex bg-slate-900/10 dark:bg-slate-900/40 p-0.5 rounded-lg border border-slate-300 dark:border-slate-700/50 w-full relative">
                      <div 
                        className="absolute inset-y-1 bg-white dark:bg-blue-600 rounded shadow transition-all duration-300 ease-out z-0"
                        style={{
                          width: 'calc(50% - 4px)',
                          left: currentLang === 'en' ? 'calc(50% + 2px)' : '2px',
                        }}
                      />
                      
                      <button 
                        className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-colors relative z-10 ${
                          currentLang === 'ru' 
                            ? 'text-blue-600 dark:text-white' 
                            : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`} 
                        onClick={() => changeLanguage('ru')}
                      >
                        RU
                      </button>
                      
                      <button 
                        className={`flex-1 py-1.5 text-xs font-bold rounded-md transition-colors relative z-10 ${
                          currentLang === 'en' 
                            ? 'text-blue-600 dark:text-white' 
                            : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`} 
                        onClick={() => changeLanguage('en')}
                      >
                        ENG
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <VaultSettingsSection theme={theme} />
              {mcp && (
                <section className={`p-4 rounded-xl border space-y-3.5 ${
                  theme === 'dark'
                    ? 'bg-slate-800/50 border-slate-700'
                    : 'bg-slate-50 border-slate-200'
                }`}>

                  <label className={`flex items-center gap-2 text-xs ${
                    mcp.pending
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={mcp.enabled}
                      disabled={mcp.pending}
                      className="rounded border-slate-600 text-blue-600 focus:ring-blue-500 w-4 h-4 shrink-0"
                      onChange={async event => {
                        setMcpError(null);
                        try {
                          await mcp.set(event.currentTarget.checked);
                        } catch (error) {
                          setMcpError(
                            String(error) === 'Error: MCP_VAULT_LOCKED'
                              ? t('Настройте или разблокируйте хранилище ключей.')
                              : `${t('Ошибка локального MCP-сервера')} (${String(error)})`
                          );
                        }
                      }}
                    />
                    <span className={`font-semibold ${
                      theme === 'dark' ? 'text-slate-200' : 'text-slate-900'
                    }`}>
                      {t('Включить локальный MCP-сервер')}
                    </span>
                  </label>

                  {mcpError && (
                    <p role="alert" className={`text-[11px] ${
                      theme === 'dark' ? 'text-red-400' : 'text-red-600'
                    }`}>
                      {mcpError}
                    </p>
                  )}
                </section>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div
                className={`p-4 rounded-xl border space-y-3.5 ${
                  theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className={`font-bold text-xs ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                    {t('Синхронизация рабочего пространства')}
                  </h4>
                </div>
                <div className="space-y-2">
                  <input
                    type="text"
                    value={uiVisibility.workspaceSyncPath || ''}
                    onChange={(e) => updateWorkspaceSyncPath(e.target.value)}
                    placeholder={t('Например: D:\\Dropbox\\workspace.json или /Users/Dropbox')}
                    className={`w-full px-3 py-1.5 rounded-lg border text-xs outline-none ${
                      theme === 'dark'
                        ? 'bg-slate-900 border-slate-700 text-slate-200 focus:border-blue-500'
                        : 'bg-white border-slate-300 text-slate-800 focus:border-blue-500'
                    }`}
                  />
                </div>
              </div>

              <div
                className={`p-4 rounded-xl border space-y-3.5 ${
                  theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <h4 className={`font-bold text-xs ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                  {t('Корневая папка дерева файлов')}
                </h4>
                <input
                  type="text"
                  value={uiVisibility.fileTreeRoot || ''}
                  onChange={(e) => updateFileTreeRoot(e.target.value)}
                  placeholder={t('Пусто: папка открытой БД, затем домашняя папка')}
                  className={`w-full px-3 py-1.5 rounded-lg border text-xs outline-none ${
                    theme === 'dark'
                      ? 'bg-slate-900 border-slate-700 text-slate-200 focus:border-blue-500'
                      : 'bg-white border-slate-300 text-slate-800 focus:border-blue-500'
                  }`}
                />
              </div>
              </div>
            </div>
          ) : activeTab === 'formatter' ? (
            <div className="space-y-5">
              <div className={`p-4 rounded-xl border space-y-3 ${
                theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
              }`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <label className={`font-bold text-xs block ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                      {t('Перечисление столбцов и выражений в одну строку')}
                    </label>
                    <p className={`text-[11px] mt-0.5 ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>
                      {t('Управляет порогом переноса строк (Expression Width). Повысьте значение, чтобы список столбцов `SELECT a, b, c` оставался в одну компактную строку.')}
                    </p>
                  </div>
                  <button
                    onClick={handleResetDefaults}
                    className={`flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded border transition-colors shrink-0 ${
                      theme === 'dark'
                        ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                        : 'bg-slate-100 border-slate-300 text-slate-900 font-bold hover:bg-slate-200 hover:text-slate-950'
                    }`}
                    title={t('Сбросить параметры к исходным значениям')}
                  >
                    <RotateCcw className="w-3 h-3 text-amber-500" />
                    <span>{t('Сбросить')}</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    { width: 1, label: 'По столбцам', desc: 'Каждый столбец с новой строки' },
                    { width: 80, label: '80 симв.', desc: 'Заполнение строк до 80 символов' },
                    { width: 120, label: '120 симв.', desc: 'Заполнение строк до 120 символов' }
                  ].map((preset) => (
                    <button
                      key={preset.width}
                      onClick={() => updateFormatter({ expressionWidth: preset.width })}
                      className={`flex-1 min-w-[140px] px-3 py-2 rounded-lg border text-left transition-all ${
                        formatterSettings.expressionWidth === preset.width
                          ? theme === 'dark'
                            ? 'border-blue-500 bg-blue-500/20 text-blue-400 shadow-xs'
                            : 'border-blue-600 bg-blue-100/90 text-blue-950 shadow-2xs'
                          : theme === 'dark'
                          ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                          : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">{t(preset.label)}</div>
                      <div className={`text-[10px] ${
                        formatterSettings.expressionWidth === preset.width
                          ? theme === 'dark' ? 'text-blue-300' : 'text-blue-800'
                          : 'opacity-75'
                      }`}>{t(preset.desc)}</div>
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <span className={`text-xs ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>{t('Макс. длина строки:')}</span>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={formatterSettings.expressionWidth}
                    onChange={(e) => updateFormatter({ expressionWidth: Math.max(1, parseInt(e.target.value) || 1) })}
                    className={`w-24 px-2.5 py-1 text-xs font-mono rounded border ${
                      theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  />
                  <span className="text-[11px] text-slate-500">{t('символов (1 = каждый столбец с новой строки)')}</span>
                </div>
              </div>

              <div className={`p-4 rounded-xl border space-y-3 ${
                theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
              }`}>
                <div>
                  <label className={`font-bold text-xs block ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                    {t('Регистр ключевых слов (SELECT, FROM, WHERE...)')}
                  </label>
                  <p className={`text-[11px] mt-0.5 ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>
                    {t('Приведение ключевых слов к верхнему или нижнему регистру')}
                  </p>
                </div>

                <div className="flex gap-2">
                  {[
                    { id: 'upper', label: 'UPPERCASE', example: 'SELECT * FROM' },
                    { id: 'lower', label: 'lowercase', example: 'select * from' },
                    { id: 'preserve', label: 'Сохранять', example: 'как написано' }
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => updateFormatter({ keywordCase: opt.id as any })}
                      className={`flex-1 px-3 py-2 rounded-lg border text-center transition-all ${
                        formatterSettings.keywordCase === opt.id
                          ? theme === 'dark'
                            ? 'border-blue-500 bg-blue-500/20 text-blue-400 shadow-xs'
                            : 'border-blue-600 bg-blue-100/90 text-blue-950 shadow-2xs'
                          : theme === 'dark'
                          ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                          : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">{t(opt.label)}</div>
                      <div className={`text-[10px] font-mono ${
                        formatterSettings.keywordCase === opt.id
                          ? theme === 'dark' ? 'text-blue-300' : 'text-blue-800'
                          : 'opacity-75'
                      }`}>{t(opt.example)}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className={`p-4 rounded-xl border grid grid-cols-1 sm:grid-cols-2 gap-4 ${
                theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
              }`}>
                <div>
                  <label className={`font-bold text-xs block mb-1.5 ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                    {t('Размер отступа')}
                  </label>
                  <select
                    value={formatterSettings.useTabs ? 'tab' : formatterSettings.tabWidth}
                    onChange={(e) => {
                      if (e.target.value === 'tab') {
                        updateFormatter({ useTabs: true, tabWidth: 2 });
                      } else {
                        updateFormatter({ useTabs: false, tabWidth: parseInt(e.target.value) || 2 });
                      }
                    }}
                    className={`w-full px-3 py-1.5 text-xs rounded border ${
                      theme === 'dark' ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  >
                    <option value="2">{t('2 пробела')}</option>
                    <option value="4">{t('4 пробела')}</option>
                    <option value="tab">{t('Табуляция (Tab)')}</option>
                  </select>
                </div>

                <div>
                  <label className={`font-bold text-xs block mb-1.5 ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                    {t('Плотные операторы')}
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer mt-2">
                    <input
                      type="checkbox"
                      checked={formatterSettings.denseOperators}
                      onChange={(e) => updateFormatter({ denseOperators: e.target.checked })}
                      className="rounded border-slate-700 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span className={`text-xs ${theme === 'dark' ? 'text-slate-300' : 'text-slate-700'}`}>
                      {t('Без пробелов вокруг операторов (`a+b`)')}
                    </span>
                  </label>
                </div>

                <div>
                  <label className={`font-bold text-xs block mb-1.5 ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                    {t('Запятые в начале строки')}
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer mt-2">
                    <input
                      type="checkbox"
                      checked={Boolean(formatterSettings.leadingCommas)}
                      onChange={(e) => updateFormatter({ leadingCommas: e.target.checked })}
                      className="rounded border-slate-700 text-blue-600 focus:ring-blue-500 w-4 h-4"
                    />
                    <span className={`text-xs ${theme === 'dark' ? 'text-slate-300' : 'text-slate-700'}`}>
                      {t('Переносить запятую на новую строку (, col)')}
                    </span>
                  </label>
                </div>
              </div>

              <div className={`p-4 rounded-xl border space-y-4 ${
                theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
              }`}>
                <div className="flex items-center justify-between">
                  <div>
                    <label className={`font-bold text-xs block ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                      {t('Шаблоны автодополнения SQL (Autocomplete)')}
                    </label>
                    <p className={`text-[11px] mt-0.5 ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>
                      {t('Добавляет, редактирует и удаляет пользовательские шаблоны для выпадающего списка автокомплита')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetTemplatesToDefault}
                    className={`flex items-center gap-1 text-[11px] px-2.5 py-1 rounded border font-semibold transition-colors shrink-0 ${
                      theme === 'dark'
                        ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                        : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                    }`}
                    title={t('Восстановить стандартные шаблоны')}
                  >
                    <RotateCcw className="w-3 h-3 text-amber-500" />
                    <span>{t('Сбросить шаблоны')}</span>
                  </button>
                </div>

                <div className={`p-3 rounded-lg border space-y-2.5 ${
                  theme === 'dark' ? 'bg-slate-900/60 border-slate-700/60' : 'bg-white border-slate-200'
                }`}>
                  <div className="text-xs font-bold flex items-center gap-1.5 text-blue-500">
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('Добавить новый шаблон')}</span>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2 items-center">
                    <input
                      type="text"
                      placeholder={t('Триггер (SELECT)')}
                      value={newKeyword}
                      onChange={(e) => setNewKeyword(e.target.value)}
                      className={`w-full sm:w-28 px-2 py-1.5 text-xs font-mono rounded border outline-none shrink-0 ${
                        theme === 'dark' ? 'bg-slate-800 border-slate-700 text-slate-200 focus:border-blue-500' : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-blue-500'
                      }`}
                    />
                    <input
                      type="text"
                      placeholder={t('Текст вставки (напр. SELECT * FROM )')}
                      value={newInsertion}
                      onChange={(e) => setNewInsertion(e.target.value)}
                      className={`w-full sm:flex-1 px-2 py-1.5 text-xs font-mono rounded border outline-none min-w-0 ${
                        theme === 'dark' ? 'bg-slate-800 border-slate-700 text-slate-200 focus:border-blue-500' : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-blue-500'
                      }`}
                    />
                    <input
                      type="text"
                      placeholder={t('Описание')}
                      value={newDesc}
                      onChange={(e) => setNewDesc(e.target.value)}
                      className={`w-full sm:w-32 px-2 py-1.5 text-xs rounded border outline-none shrink-0 ${
                        theme === 'dark' ? 'bg-slate-800 border-slate-700 text-slate-200 focus:border-blue-500' : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-blue-500'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={handleAddTemplate}
                      disabled={!newKeyword.trim()}
                      className="p-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-xs rounded transition-colors shrink-0 flex items-center justify-center h-8 w-8 max-sm:self-end"
                      title={t('Добавить шаблон')}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {templates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className={`p-2.5 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-mono ${
                        theme === 'dark' ? 'bg-slate-850/70 border-slate-700/60' : 'bg-white border-slate-250 shadow-2xs'
                      }`}
                    >
                      {editingId === tpl.id ? (
                        <div className="flex-1 flex flex-col sm:flex-row gap-1.5 items-center w-full min-w-0">
                          <input
                            type="text"
                            placeholder={t('Триггер')}
                            value={editKeyword}
                            onChange={(e) => setEditKeyword(e.target.value)}
                            className={`w-full sm:w-28 shrink-0 px-2 py-1 text-xs font-mono rounded border min-w-0 ${
                              theme === 'dark' ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-slate-50 border-slate-300 text-slate-900'
                            }`}
                          />
                          <input
                            type="text"
                            placeholder={t('Текст вставки')}
                            value={editInsertion}
                            onChange={(e) => setEditInsertion(e.target.value)}
                            className={`w-full sm:flex-1 px-2 py-1 text-xs font-mono rounded border min-w-0 ${
                              theme === 'dark' ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-slate-50 border-slate-300 text-slate-900'
                            }`}
                          />
                          <input
                            type="text"
                            placeholder={t('Описание')}
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                            className={`w-full sm:w-28 shrink-0 px-2 py-1 text-xs rounded border min-w-0 ${
                              theme === 'dark' ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-slate-50 border-slate-300 text-slate-900'
                            }`}
                          />
                          <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                            <button
                              type="button"
                              onClick={handleSaveEditTemplate}
                              className="p-1.5 bg-emerald-600 text-white rounded hover:bg-emerald-500 transition-colors"
                              title={t('Сохранить изменения')}
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="p-1.5 bg-slate-600 text-white rounded hover:bg-slate-500 transition-colors"
                              title={t('Отмена')}
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 overflow-hidden flex-1">
                            <Code className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                            <span className="font-bold text-blue-400 shrink-0">{tpl.keyword}</span>
                            <span className={`text-[11px] truncate ${theme === 'dark' ? 'text-slate-400' : 'text-slate-500'}`}>
                              → {tpl.insertion || tpl.keyword}
                            </span>
                            {tpl.description && (
                              <span className={`text-[10px] italic truncate shrink-0 ${theme === 'dark' ? 'text-slate-500' : 'text-slate-400'}`}>
                                ({tpl.description})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                            <button
                              type="button"
                              onClick={() => handleStartEditTemplate(tpl)}
                              className={`p-1 rounded transition-colors ${
                                theme === 'dark' ? 'hover:bg-slate-700 text-slate-400 hover:text-slate-200' : 'hover:bg-slate-100 text-slate-500 hover:text-slate-800'
                              }`}
                              title={t('Редактировать шаблон')}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteTemplate(tpl.id)}
                              className="p-1 rounded text-red-400 hover:bg-red-500/20 hover:text-red-300 transition-colors"
                              title={t('Удалить шаблон')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className={`p-4 rounded-xl border space-y-4 ${
                theme === 'dark' ? 'bg-slate-800/50 border-slate-700' : 'bg-slate-50 border-slate-200'
              }`}>
                <div className="flex items-center justify-between">
                  <div>
                    <label className={`font-bold text-xs block ${theme === 'dark' ? 'text-slate-200' : 'text-slate-900'}`}>
                      {t('Быстрые действия над результатами запроса (Quick Actions)')}
                    </label>
                    <p className={`text-[11px] mt-0.5 ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>
                      {t('Настройка шаблонов быстрых действий для кнопки «Быстрые действия» (использует {table})')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetQuickActions}
                    className={`flex items-center gap-1 text-[11px] px-2.5 py-1 rounded border font-semibold transition-colors shrink-0 ${
                      theme === 'dark'
                        ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                        : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                    }`}
                    title={t('Восстановить быстрые действия по умолчанию')}
                  >
                    <RotateCcw className="w-3 h-3 text-amber-500" />
                    <span>{t('Сбросить действия')}</span>
                  </button>
                </div>

                <div className={`p-3 rounded-lg border space-y-2.5 ${
                  theme === 'dark' ? 'bg-slate-900/60 border-slate-700/60' : 'bg-white border-slate-200'
                }`}>
                  <div className="text-xs font-bold flex items-center gap-1.5 text-amber-500">
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('Добавить быстрое действие')}</span>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2 items-center">
                    <input
                      type="text"
                      placeholder={t('Название (напр. Схема)')}
                      value={newQaName}
                      onChange={(e) => setNewQaName(e.target.value)}
                      className={`w-full sm:w-36 px-2 py-1.5 text-xs rounded border outline-none shrink-0 ${
                        theme === 'dark' ? 'bg-slate-800 border-slate-700 text-slate-200 focus:border-amber-500' : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-amber-500'
                      }`}
                    />
                    <input
                      type="text"
                      placeholder={t('Запрос (напр. SELECT * FROM {table} LIMIT 10;)')}
                      value={newQaTemplate}
                      onChange={(e) => setNewQaTemplate(e.target.value)}
                      className={`w-full sm:flex-1 px-2 py-1.5 text-xs font-mono rounded border outline-none min-w-0 ${
                        theme === 'dark' ? 'bg-slate-800 border-slate-700 text-slate-200 focus:border-amber-500' : 'bg-slate-50 border-slate-300 text-slate-900 focus:border-amber-500'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={handleAddQuickAction}
                      disabled={!newQaName.trim() || !newQaTemplate.trim()}
                      className="p-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold text-xs rounded transition-colors shrink-0 flex items-center justify-center h-8 w-8 max-sm:self-end"
                      title={t('Добавить действие')}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {quickActions.map((qa) => (
                    <div
                      key={qa.id}
                      className={`p-2.5 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-mono ${
                        theme === 'dark' ? 'bg-slate-850/70 border-slate-700/60' : 'bg-white border-slate-250 shadow-2xs'
                      }`}
                    >
                      {editingQaId === qa.id ? (
                        <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2 items-center w-full">
                          <input
                            type="text"
                            value={editQaName}
                            onChange={(e) => setEditQaName(e.target.value)}
                            className={`px-2 py-1 text-xs rounded border ${
                              theme === 'dark' ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-slate-50 border-slate-300 text-slate-900'
                            }`}
                          />
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editQaTemplate}
                              onChange={(e) => setEditQaTemplate(e.target.value)}
                              className={`flex-1 px-2 py-1 text-xs font-mono rounded border ${
                                theme === 'dark' ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-slate-50 border-slate-300 text-slate-900'
                              }`}
                            />
                            <button
                              type="button"
                              onClick={handleSaveEditQuickAction}
                              className="p-1 bg-emerald-600 text-white rounded hover:bg-emerald-500 transition-colors"
                              title={t('Сохранить изменения')}
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingQaId(null)}
                              className="p-1 bg-slate-600 text-white rounded hover:bg-slate-500 transition-colors"
                              title={t('Отмена')}
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 overflow-hidden flex-1">
                            <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span className="font-bold text-amber-500 shrink-0">{t(qa.name)}</span>
                            <span className={`text-[11px] font-mono truncate ${theme === 'dark' ? 'text-slate-400' : 'text-slate-600'}`}>
                              → {qa.template}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                            <button
                              type="button"
                              onClick={() => handleStartEditQuickAction(qa)}
                              className={`p-1 rounded transition-colors ${
                                theme === 'dark' ? 'hover:bg-slate-700 text-slate-400 hover:text-slate-200' : 'hover:bg-slate-100 text-slate-500 hover:text-slate-800'
                              }`}
                              title={t('Редактировать действие')}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteQuickAction(qa.id)}
                              className="p-1 rounded text-red-400 hover:bg-red-500/20 hover:text-red-300 transition-colors"
                              title={t('Удалить действие')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (activeTab === 'excel' && uiVisibility.showExcelExport !== false) ? (
            <ExcelSettingsTab
              theme={theme}
              excelSettings={excelSettings}
              updateExcel={updateExcel}
              handleResetExcel={handleResetExcel}
            />
          ) : (
            <div className="space-y-6">
              {categories.map((cat, index) => {
                const items = DEFAULT_HOTKEYS.filter((h) => h.category === cat);
                if (items.length === 0) return null;

                return (
                  <div key={cat} className="space-y-2">
                    <div className={`flex items-center justify-between border-b pb-1 ${
                      theme === 'dark' ? 'border-slate-700/50' : 'border-slate-300'
                    }`}>
                      <h3 className={`text-xs uppercase font-bold tracking-wider ${
                        theme === 'dark' ? 'text-slate-400' : 'text-slate-900'
                      }`}>
                        {t(cat)}
                      </h3>
                      {index === 0 && (
                        <button
                          onClick={handleResetDefaults}
                          className={`flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded border transition-colors ${
                            theme === 'dark'
                              ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-slate-100'
                              : 'bg-slate-100 border-slate-300 text-slate-900 font-bold hover:bg-slate-200 hover:text-slate-950'
                          }`}
                          title={t('Сбросить параметры к исходным значениям')}
                        >
                          <RotateCcw className="w-3 h-3 text-amber-500" />
                          <span>{t('Сбросить')}</span>
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {items.map((item) => {
                        const currentKey = hotkeys[item.id] || item.defaultKey;
                        const isListening = listeningActionId === item.id;

                        return (
                          <div
                            key={item.id}
                            className={`flex items-center justify-between p-2.5 rounded-lg border transition-all ${
                              item.id === 'tabSwitchModifier' ? 'max-md:flex-col max-md:items-stretch max-md:gap-2' : ''
                            } ${
                              isListening
                                ? 'border-amber-500 bg-amber-500/10'
                                : theme === 'dark'
                                ? 'bg-slate-800/40 border-slate-700/60 hover:bg-slate-800/80'
                                : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            <div className="pr-4">
                              <div className={`font-semibold text-xs ${
                                theme === 'dark' ? 'text-slate-100' : 'text-slate-900 font-bold'
                              }`}>
                                {t(item.label)}
                              </div>
                              <div className={`text-[11px] ${
                                theme === 'dark' ? 'text-slate-400' : 'text-slate-700'
                              }`}>{t(item.description)}</div>
                              {hotkeyConflict?.actionId === item.id && (
                                <div className="text-[11px] font-semibold text-amber-500">
                                  {t('Сочетание уже занято:')} {t(DEFAULT_HOTKEYS.find(h => h.id === hotkeyConflict.withId)?.label ?? hotkeyConflict.withId)}
                                </div>
                              )}
                            </div>

                            {item.id === 'tabSwitchModifier' ? (
                              <select
                                value={hotkeys.tabSwitchModifier || 'Ctrl'}
                                onChange={(e) => {
                                  const updated = { ...hotkeys, tabSwitchModifier: e.target.value };
                                  onUpdateHotkeys(updated);
                                  localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
                                }}
                                className={`px-3 py-1.5 rounded font-mono text-xs font-bold border shadow-xs outline-none transition-all cursor-pointer max-md:w-full ${
                                  theme === 'dark'
                                    ? 'bg-slate-750 border-slate-600 text-blue-400 hover:bg-slate-700'
                                    : 'bg-white border-slate-300 text-blue-800 font-bold hover:bg-slate-100'
                                }`}
                              >
                                <option value="Ctrl">Ctrl (Ctrl+1 .. Ctrl+9)</option>
                                <option value="Alt">Alt (Alt+1 .. Alt+9)</option>
                                <option value="Shift">Shift (Shift+1 .. Shift+9)</option>
                                <option value="Meta">Cmd / Win (Meta+1 .. Meta+9)</option>
                              </select>
                            ) : (
                              <button
                                onClick={() => { setHotkeyConflict(null); setListeningActionId(isListening ? null : item.id); }}
                                className={`px-3 py-1.5 rounded font-mono text-xs font-bold border shadow-xs transition-all shrink-0 min-w-[100px] text-center ${
                                  isListening
                                    ? 'bg-amber-500 text-slate-900 border-amber-400 animate-pulse'
                                    : theme === 'dark'
                                    ? 'bg-slate-750 hover:bg-slate-700 border-slate-600 text-blue-400 hover:text-blue-300'
                                    : 'bg-white hover:bg-slate-100 border-slate-300 text-blue-800 font-bold shadow-2xs'
                                }`}
                              >
                                {isListening ? t('Нажмите клавиши...') : currentKey}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          className={`p-3.5 px-5 border-t flex items-center justify-between shrink-0 gap-3 text-sm truncate ${
            theme === 'dark' ? 'bg-slate-800 border-slate-700' : 'bg-slate-100 border-slate-200'
          }`}
        >
          <div className="flex items-center gap-2">
            <button
              onClick={handleExportLocalStorage}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold transition-all ${
                theme === 'dark'
                  ? 'bg-slate-750 hover:bg-slate-700 border-slate-600 text-slate-200'
                  : 'bg-white hover:bg-slate-50 border-slate-300 text-slate-800 shadow-2xs'
              }`}
              title={t('Экспортировать все настройки, шаблоны и историю в JSON файл')}
            >
              <Download className="w-3.5 h-3.5 text-blue-500" />
              <span>{t('Экспорт')}</span>
            </button>

            <label
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-semibold transition-all cursor-pointer ${
                theme === 'dark'
                  ? 'bg-slate-750 hover:bg-slate-700 border-slate-600 text-slate-200'
                  : 'bg-white hover:bg-slate-50 border-slate-300 text-slate-800 shadow-2xs'
              }`}
              title={t('Импортировать резервную копию JSON для переноса на другой ПК')}
            >
              <Upload className="w-3.5 h-3.5 text-emerald-500" />
              <span>{t('Импорт')}</span>
              <input
                type="file"
                accept=".json"
                onChange={handleImportLocalStorage}
                className="hidden"
              />
            </label>
          </div>

          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs rounded-md shadow-sm transition-colors"
          >
            {t('Готово')}
          </button>
        </div>
      </div>
    </div>
  );
};

