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

export function selectSqlForMcp(editor: SqlEditorRef, sql: string, range?: Range | null) {
  if (range) {
    const document = normalizeLines(sql);
    validateRange(document, range);
    if (!document.slice(range.from, range.to).trim()) throw new Error('EMPTY_SELECTION');
    editor.setSelectionRange(range.from, range.to);
  }
  if (!editor.getSelection()?.text.trim()) throw new Error('EMPTY_SELECTION');
}
