import { expect, it, vi } from 'vitest';
import { analysisConnection, isNativeAnalysisBusy } from '../../src/analysis/transport';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke }));
vi.mock('../../src/lib/duckdbWasm', () => ({ getAnalysisWasmConnection: vi.fn() }));

it('tracks overlapping native Perspective calls until both settle, including a failed call', async () => {
  const pending: Array<{ resolve: (value: number[]) => void; reject: (error: Error) => void }> = [];
  invoke.mockReset().mockImplementation(() => new Promise<number[]>((resolve, reject) => {
    pending.push({ resolve, reject });
  }));
  const trace = vi.fn();
  const connection = await analysisConnection('native', trace);
  expect(isNativeAnalysisBusy()).toBe(false);
  const run = (sql: string) => connection.useUnsafe((bindings, conn) => bindings.runQuery(conn, sql));
  const first = run('SELECT 1');
  const second = run('SELECT 2');
  const secondFailure = expect(second).rejects.toThrow('native failure');
  expect(isNativeAnalysisBusy()).toBe(true);
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  expect(invoke).toHaveBeenCalledWith('analysis_query_arrow', { sql: 'SELECT 1' });
  pending[0].resolve([1, 2, 3]);
  await expect(first).resolves.toEqual(new Uint8Array([1, 2, 3]));
  expect(isNativeAnalysisBusy()).toBe(true);
  pending[1].reject(new Error('native failure'));
  await secondFailure;
  expect(isNativeAnalysisBusy()).toBe(false);
  expect(trace).toHaveBeenCalledTimes(2);
});
