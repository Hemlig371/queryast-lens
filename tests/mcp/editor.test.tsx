// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { afterEach, expect, it, vi } from 'vitest';
import { SqlEditor, type SqlEditorRef } from '../../src/components/SqlEditor';
import { editActiveSql, selectSqlForMcp } from '../../src/mcp/editor';

afterEach(() => vi.unstubAllGlobals());

it('edits the real CodeMirror document, supports undo and redo, and selects only the requested SQL', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom does not implement range layout, which CodeMirror reads when painting a selection.
  const range = window.Range.prototype;
  const geometry = Object.getOwnPropertyDescriptors(range);
  Object.defineProperties(range, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const editorRef = { current: null as SqlEditorRef | null };
  let sql = 'SELECT 1;\nSELECT 2;';
  const onChange = (text: string) => { sql = text; };

  try {
    await act(async () => root.render(
      <SqlEditor editorRef={editorRef} docId="first" value={sql} onChange={onChange} theme="light" />,
    ));
    const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!;
    const editor = editorRef.current!;
    expect(editor.getDocumentId()).toBe('first');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 1;')).toThrow('EMPTY_SELECTION');
    expect(() => selectSqlForMcp(editor, sql, undefined as unknown as string)).toThrow('SQL_REQUIRED');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 1;', { from: 0, to: 999 })).toThrow('INVALID_RANGE');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 9;', { from: 10, to: 19 })).toThrow('SQL_MISMATCH');
    expect(editor.getSelection()?.text).toBe('');
    expect(() => selectSqlForMcp(editor, sql, sql, { from: 0, to: 1 }, 'all')).toThrow('INVALID_SCOPE');
    act(() => selectSqlForMcp(editor, sql.replace('\n', '\r\n'), sql, null, 'all'));
    expect(editor.getSelection()?.text).toBe(sql);
    act(() => selectSqlForMcp(editor, sql, 'SELECT 2;', { from: 10, to: 19 }));
    expect(editor.getSelection()?.text).toBe('SELECT 2;');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 2; ')).toThrow('SQL_MISMATCH');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 2;')).not.toThrow();
    // Even if the App snapshot matches, the actual editor must match as well.
    act(() => {
      expect(() => selectSqlForMcp(editor, 'SELECT 1;\nSELECT 9;', 'SELECT 9;', { from: 10, to: 19 })).toThrow('SQL_MISMATCH');
    });

    act(() => editActiveSql(editor, sql, { operation: 'replace_selection', text: 'SELECT 3;' }));
    expect(sql).toBe('SELECT 1;\nSELECT 3;');
    expect(() => selectSqlForMcp(editor, sql, 'SELECT 2;', { from: 10, to: 19 })).toThrow('SQL_MISMATCH');
    act(() => { expect(undo(view)).toBe(true); });
    expect(sql).toBe('SELECT 1;\nSELECT 2;');
    act(() => { expect(redo(view)).toBe(true); });
    expect(sql).toBe('SELECT 1;\nSELECT 3;');

    act(() => editActiveSql(editor, sql, { operation: 'replace_range', from: 7, to: 8, text: '4' }));
    expect(sql).toBe('SELECT 4;\nSELECT 3;');
    act(() => editActiveSql(editor, sql, { operation: 'append', text: '\r\nSELECT 5;' }));
    expect(sql).toBe('SELECT 4;\nSELECT 3;\nSELECT 5;');
    act(() => editActiveSql(editor, sql, { operation: 'replace_all', text: 'SELECT 6;' }));
    expect(sql).toBe('SELECT 6;');

    await act(async () => root.render(
      <SqlEditor editorRef={editorRef} docId="second" value="SELECT 7;" onChange={onChange} theme="light" />,
    ));
    expect(editor.getDocumentId()).toBe('second');
    expect(view.state.doc.toString()).toBe('SELECT 7;');
    expect(undo(view)).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    for (const key of ['getClientRects', 'getBoundingClientRect'] as const) {
      if (geometry[key]) Object.defineProperty(range, key, geometry[key]);
      else Reflect.deleteProperty(range, key);
    }
  }
});
