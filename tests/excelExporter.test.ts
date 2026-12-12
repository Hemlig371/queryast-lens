import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/utils/exportUtils', () => ({
  downloadFileWithFallback: vi.fn().mockResolvedValue(undefined)
}));

describe('excelExporter utils', () => {
  describe('exportToExcel with formatting features', () => {
    it('runs exportToExcel without crashing when formatExistingRowAsTotal and formatExistingColumnAsTotal are enabled', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const data = [
        { category: 'A', value: 10 },
        { category: 'A', value: 20 },
        { category: 'Итого', value: 30 }
      ];
      const columns = ['category', 'value'];
      const columnTypes = { category: 'String', value: 'Int32' };

      await exportToExcel({
        data,
        columns,
        columnTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS,
          enableTotalsRow: false,
          formatExistingRowAsTotal: true,
          totalsRowPosition: 'bottom',
          formatExistingColumnAsTotal: true,
          totalsColumnPosition: 'right'
        }
      });
    });

    it('runs exportToExcel with categoryGroupFormatSubtotals', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const dataGrade = [
        { department: 'Sales', employee: 'Alice', salary: 50000 },
        { department: 'Sales', employee: 'Bob', salary: 60000 },
        { department: 'IT', employee: 'Charlie', salary: 80000 }
      ];
      const cols = ['department', 'employee', 'salary'];
      const colTypes = { department: 'String', employee: 'String', salary: 'Int32' };

      await exportToExcel({
        data: dataGrade,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS,
          categoryGroupColumn: 1,
          categoryGroupCleanDuplicates: true,
          categoryGroupFormatSubtotals: true,
          categorySubtotalBgColor: 'E2E8F0',
          categorySubtotalTextColor: '0F172A',
          categorySubtotalBold: true
        }
      });
    });

    it('runs exportToExcel with both categoryGroupFormatSubtotals and formatExistingRowAsTotal', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const dataGrade = [
        { department: 'Sales', employee: 'Alice', salary: 50000 },
        { department: 'Sales', employee: 'Bob', salary: 60000 },
        { department: 'IT', employee: 'Charlie', salary: 80000 },
        { department: 'Итого', employee: '', salary: 190000 }
      ];
      const cols = ['department', 'employee', 'salary'];
      const colTypes = { department: 'String', employee: 'String', salary: 'Int32' };

      await exportToExcel({
        data: dataGrade,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS,
          categoryGroupColumn: 1,
          categoryGroupCleanDuplicates: true,
          categoryGroupFormatSubtotals: true,
          categorySubtotalBgColor: 'E2E8F0',
          categorySubtotalTextColor: '0F172A',
          categorySubtotalBold: true,
          formatExistingRowAsTotal: true,
          totalsRowPosition: 'bottom',
          totalsRowBgColor: 'CBD5E1',
          totalsRowTextColor: '000000',
          totalsRowBold: true
        }
      });
    });

    it('runs exportToExcel with skipColumnIndex and @skip directive', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const dataSample = [
        { hidden_group: 'A', name: 'Product 1', price: 100 },
        { hidden_group: 'A', name: 'Product 2', price: 200 },
        { hidden_group: 'B', name: 'Product 3', price: 300 }
      ];
      const cols = ['hidden_group', 'name', 'price'];
      const colTypes = { hidden_group: 'String', name: 'String', price: 'Int32' };

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS,
          skipColumnIndex: 1,
          categoryGroupColumn: 1,
          categoryGroupFormatSubtotals: true
        }
      });

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS
        },
        sqlQuery: 'SELECT * FROM products /* @skip: hidden_group @group: 1 */'
      });
    });

    it('runs exportToExcel with hideColumnIndex and @hide directive', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const dataSample = [
        { id: 1, name: 'Product 1', secret_code: 'X100', price: 100 },
        { id: 2, name: 'Product 2', secret_code: 'X200', price: 200 }
      ];
      const cols = ['id', 'name', 'secret_code', 'price'];
      const colTypes = { id: 'Int32', name: 'String', secret_code: 'String', price: 'Int32' };

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS,
          hideColumnIndex: 3
        }
      });

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: {
          ...DEFAULT_EXCEL_SETTINGS
        },
        sqlQuery: 'SELECT * FROM products /* @hide: secret_code */'
      });
    });

    it('parses @preset directive from comments and applies preset settings', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');
      const { saveUserExcelPresets, getSavedExcelPresets } = await import('../src/utils/excelSettingsStorage');

      const existingPresets = getSavedExcelPresets();
      saveUserExcelPresets([
        ...existingPresets,
        {
          id: 'test_financial',
          name: 'Financial',
          settings: {
            ...DEFAULT_EXCEL_SETTINGS,
            reportTitle: 'Financial Report',
            enableReportTitle: true,
            headerBgColor: '1E3A8A'
          }
        }
      ]);

      const dataSample = [{ id: 1, amount: 500 }];
      const cols = ['id', 'amount'];
      const colTypes = { id: 'Int32', amount: 'Int32' };

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: { ...DEFAULT_EXCEL_SETTINGS, reportTitle: 'Initial Title' },
        sqlQuery: '/* @preset: Financial */\nSELECT * FROM reports'
      });
    });

    it('parses @excel_save along with other tags without error', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');

      const dataSample = [{ id: 1, amount: 500 }];
      const cols = ['id', 'amount'];
      const colTypes = { id: 'Int32', amount: 'Int32' };

      await exportToExcel({
        data: dataSample,
        columns: cols,
        columnTypes: colTypes,
        settings: { ...DEFAULT_EXCEL_SETTINGS },
        sqlQuery: '/* @excel_save: /tmp/test_report.xlsx @sheet: MySheet @totals: SUM */ SELECT * FROM t'
      });
    });

    // порядок столбцов задаёт список columns; числовые имена и уникализированные дубли не теряются
    it('порядок столбцов берётся из columns, а не из ключей объекта (числовые имена)', async () => {
      const { exportToExcel } = await import('../src/utils/excelExporter');
      const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');
      const { downloadFileWithFallback } = await import('../src/utils/exportUtils');
      const ExcelJS = (await import('exceljs')).default;

      const data = [{ '1': 'y', '2': 'x', b: 'z', b_2: 'w' }];
      await exportToExcel({
        data,
        columns: ['2', '1', 'b', 'b_2'],
        columnTypes: { '1': 'String', '2': 'String', b: 'String', b_2: 'String' },
        settings: { ...DEFAULT_EXCEL_SETTINGS }
      });

      const calls = (downloadFileWithFallback as any).mock.calls;
      const blob: Blob = calls[calls.length - 1][0];
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await blob.arrayBuffer());
      const ws = wb.worksheets[0];
      const wanted = ['2', '1', 'b', 'b_2'];
      let headers: string[] | null = null;
      ws.eachRow((row) => {
        const vals = (row.values as any[]).slice(1).map((v) => String(v ?? ''));
        if (!headers && vals.includes('b_2')) headers = vals.filter((v) => wanted.includes(v));
      });
      expect(headers).toEqual(wanted);
    });
  });
});

it('preserves NULL versus empty text and cell styles after XLSX round trip', async () => {
  const { exportToExcel } = await import('../src/utils/excelExporter');
  const { DEFAULT_EXCEL_SETTINGS } = await import('../src/types/excelSettings');
  const { downloadFileWithFallback } = await import('../src/utils/exportUtils');
  const ExcelJS = (await import('exceljs')).default;
  const columns = ['nil', 'missing', 'empty', 'zero', 'textZero', 'bool', 'decimal', 'formula'];
  const row = {nil:null, missing:undefined, empty:'', zero:0, textZero:'0', bool:false, decimal:123.45, formula:'=1+2'};
  await exportToExcel({
    data: [row, row],
    columns,
    columnTypes: {nil:'Int32', missing:'Int32', empty:'String', zero:'Int32', textZero:'String', bool:'Boolean', decimal:'Float64', formula:'String'},
    settings: {...DEFAULT_EXCEL_SETTINGS, enableTotalsRow:false, enableRowZebra:true, numberFormat:'decimal2'},
  });
  const calls = vi.mocked(downloadFileWithFallback).mock.calls;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await calls[calls.length - 1][0].arrayBuffer());
  const ws = wb.worksheets[0];
  const cells = ws.getRow(3);
  const expected = [
    [null, ExcelJS.ValueType.Null],
    [null, ExcelJS.ValueType.Null],
    ['', ExcelJS.ValueType.String],
    [0, ExcelJS.ValueType.Number],
    ['0', ExcelJS.ValueType.String],
    [false, ExcelJS.ValueType.Boolean],
    [123.45, ExcelJS.ValueType.Number],
  ];
  expected.forEach(([value, type], index) => {
    const cell = cells.getCell(index + 1);
    expect(cell.value).toBe(value);
    expect(cell.type).toBe(type);
  });
  expect(cells.getCell(8).type).toBe(ExcelJS.ValueType.Formula);
  expect(cells.getCell(8).formula).toBe('1+2');
  const numeric = cells.getCell(4);
  expect(numeric.border.top?.style).toBe('thin');
  expect(numeric.fill).toMatchObject({type:'pattern',pattern:'solid'});
  expect(numeric.numFmt).toBeTruthy();
  for (const index of [1, 2]) {
    const cell = cells.getCell(index);
    expect(cell.border).toEqual(numeric.border);
    expect(cell.fill).toEqual(numeric.fill);
    expect(cell.numFmt).toEqual(numeric.numFmt);
  }
});
