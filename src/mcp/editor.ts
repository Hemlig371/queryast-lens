import type { SqlEditorRef } from '../components/SqlEditor';
import { validateRange } from './queryState';
import type { McpCommand, Range } from './useMcpBridge';

type Edit = Extract<McpCommand, { tool: 'edit_tab' }>['args'];
const normalizeLines = (text: string) => text.replace(/\r\n?/g, '\n');

export function editActiveSql(editor: SqlEditorRef, sql: string, edit: Edit) {
  const length = normalizeLines(sql).length;
  const text = normalizeLines(edit.text);
  switch (edit.operation) {
    case 'replace_selection':
      editor.replaceSelection(text);
      break;
    case 'replace_all':
      editor.replaceRange(text, 0, length, 'end');
      break;
    case 'append':
      editor.replaceRange(text, length, length, 'end');
      break;
    case 'replace_range':
      validateRange(normalizeLines(sql), edit);
      editor.replaceRange(text, edit.from, edit.to, 'end');
      break;
  }
}

export function selectSqlForMcp(
  editor: SqlEditorRef,
  sql: string,
  expectedSql: string,
  range?: Range | null,
  scope?: 'all' | null,
) {
  if (typeof expectedSql !== 'string') throw new Error('SQL_REQUIRED');
  if (scope != null) {
    if (scope !== 'all' || range != null) throw new Error('INVALID_SCOPE');
    range = { from: 0, to: normalizeLines(sql).length };
  }

  if (range) {
    const document = normalizeLines(sql);
    validateRange(document, range);
    const selectedSql = document.slice(range.from, range.to);
    if (!selectedSql.trim()) throw new Error('EMPTY_SELECTION');
    if (selectedSql !== expectedSql) throw new Error('SQL_MISMATCH');
    editor.setSelectionRange(range.from, range.to);
  }

  // Check the actual CodeMirror selection, not just the App's SQL snapshot.
  const selection = editor.getSelection();
  if (!selection?.text.trim()) throw new Error('EMPTY_SELECTION');
  if (range && (selection.start !== range.from || selection.end !== range.to)) {
    throw new Error('INVALID_RANGE');
  }
  if (selection.text !== expectedSql) throw new Error('SQL_MISMATCH');
}
