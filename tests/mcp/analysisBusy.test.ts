import { expect, it, vi } from 'vitest';
import { analysisConnection, isNativeAnalysisBusy } from '../../src/analysis/transport';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/tauri', () => ({ invoke }));
vi.mock('../../src/lib/duckdbWasm', () => ({ getAnalysisWasmConnection: vi.fn() }));

it('tracks overlapping native Perspective calls until both settle, including a failed call', async () => {
  // Resolve the dynamically imported mock before starting overlapping requests.
  // Concurrent first imports can race in Vitest's module loader.
  expect((await import('@tauri-apps/api/tauri')).invoke).toBe(invoke);
  const pending = new Map<string, { resolve: (value: number[]) => void; reject: (error: Error) => void }>();
  invoke.mockReset().mockImplementation((_command: string, args: { sql: string }) =>
    new Promise<number[]>((resolve, reject) => {
      pending.set(args.sql, { resolve, reject });
    }));
  const trace = vi.fn();
  const connection = await analysisConnection('native', trace);
  expect(isNativeAnalysisBusy()).toBe(false);

  const run = (sql: string) => {
    const promise = connection.useUnsafe((bindings, conn) => bindings.runQuery(conn, sql));
    // Attach rejection handlers immediately, but assert only after explicit settlement.
    return Promise.resolve(promise).then(
      value => ({ ok: true as const, value }),
      error => ({ ok: false as const, error }),
    );
  };

  const first = run('SELECT 1');
  let second: ReturnType<typeof run> | undefined;
  try {
    await vi.waitFor(() => expect(pending.has('SELECT 1')).toBe(true));
    expect(isNativeAnalysisBusy()).toBe(true);
    // First request is still in flight; only the import has completed.
    second = run('SELECT 2');
    await vi.waitFor(() => expect(pending.has('SELECT 2')).toBe(true));
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith('analysis_query_arrow', { sql: 'SELECT 1' });
    expect(invoke).toHaveBeenCalledWith('analysis_query_arrow', { sql: 'SELECT 2' });
    expect(isNativeAnalysisBusy()).toBe(true);

    pending.get('SELECT 1')!.resolve([1, 2, 3]);
    expect(await first).toEqual({ ok: true, value: new Uint8Array([1, 2, 3]) });
    expect(isNativeAnalysisBusy()).toBe(true);

    pending.get('SELECT 2')!.reject(new Error('native failure'));
    const failure = await second;
    expect(failure).toEqual({ ok: false, error: expect.objectContaining({ message: 'native failure' }) });
    expect(isNativeAnalysisBusy()).toBe(false);
    expect(trace).toHaveBeenCalledTimes(2);
  } finally {
    // Release every mocked IPC promise even if an assertion fails.
    for (const request of pending.values()) request.resolve([]);
    await Promise.all([first, second]);
  }
});
