import { describe, expect, it } from 'vitest';
import { createMcpQueries, validateRange } from '../../src/mcp/queryState';
import { createRunTracker } from '../../src/utils/queryRun';

describe('MCP query observations', () => {
  it('keeps waiting separate from cancellation and waits for the executor to return', async () => {
    const tracker = createRunTracker();
    const queries = createMcpQueries();
    const signal = new AbortController().signal;
    let finish!: () => void;

    const started = queries.start(async observer => {
      const run = tracker.begin('tab');
      observer.start(run);
      try {
        await new Promise<void>(resolve => { finish = resolve; });
      } finally {
        run.finish();
      }
    });
    const query = queries.get(started.query_id);
    expect(await query.wait(0, signal)).toEqual(started);
    expect(tracker.outstandingCount()).toBe(1);
    expect(tracker.cancelAll()).toBe(1);
    expect(tracker.activeCount()).toBe(0);
    expect(tracker.outstandingCount()).toBe(1);
    expect(await query.wait(0, signal)).toEqual({ ...started, status: 'cancelling' });
    finish();
    expect(await query.wait(100, signal)).toEqual({ ...started, status: 'cancelled' });
    expect(tracker.outstandingCount()).toBe(0);
  });

  it('captures each result directly from its run, including ordered columns and nulls', async () => {
    const queries = createMcpQueries();
    const tracker = createRunTracker();
    const signal = new AbortController().signal;
    const columns = ['10', '2', 'duplicate', 'duplicate_1'];
    const results = [{ '10': '9223372036854775807', '2': '3.140', duplicate: '2026-01-03', duplicate_1: null }];
    const types = { '10': 'BIGINT', '2': 'DECIMAL(5,3)', duplicate: 'DATE', duplicate_1: 'VARCHAR' };
    const first = queries.start(async observer => {
      const run = tracker.begin('tab');
      observer.start(run);
      observer.update({ results, columns, colTypes: types, duration: '0.01' });
      run.finish();
    });
    const second = queries.start(async observer => {
      const run = tracker.begin('tab');
      observer.start(run);
      observer.update({ results: [] });
      observer.update({ error: 'DuckDB error' });
      run.finish();
    });
    await queries.get(first.query_id).wait(100, signal);
    await queries.get(second.query_id).wait(100, signal);
    expect(queries.get(first.query_id).snapshot(true)).toEqual({
      query_id: first.query_id,
      status: 'completed',
      payload: {
        duckDbResults: results, resultColumns: columns, resultColumnTypes: types,
        queryExecutionDuration: '0.01', duckDbError: null, duckDbPage: 1,
      },
    });
    expect(queries.get(second.query_id).snapshot(true)).toMatchObject({
      status: 'failed',
      payload: { duckDbResults: [], resultColumns: null, duckDbError: 'DuckDB error' },
    });
  });

  it('stops MCP waiters while a native run remains in progress', async () => {
    const tracker = createRunTracker();
    const queries = createMcpQueries();
    const controller = new AbortController();
    let finish!: () => void;
    const started = queries.start(async observer => {
      const run = tracker.begin('tab');
      observer.start(run);
      await new Promise<void>(resolve => { finish = resolve; });
      run.finish();
    });
    const query = queries.get(started.query_id);
    const waiting = query.wait(10000, controller.signal);
    controller.abort();
    queries.clear();
    await expect(waiting).rejects.toThrow('MCP_STOPPED');
    expect(tracker.activeCount()).toBe(1);
    expect(query.run?.signal.aborted).toBe(false);
    expect(() => queries.get(started.query_id)).toThrow('QUERY_NOT_FOUND');
    finish();
    expect(await query.wait(100, new AbortController().signal)).toMatchObject({ status: 'completed' });
  });

  it('validates UTF-16 ranges including reversed, fractional, and split surrogate offsets', () => {
    const sql = 'a🦆b';
    expect(() => validateRange(sql, { from: 1, to: 3 })).not.toThrow();
    for (const range of [
      { from: -1, to: 3 }, { from: 3, to: 1 }, { from: 0, to: 5 },
      { from: 1.5, to: 3 }, { from: 2, to: 3 }, { from: 0, to: 2 },
    ]) {
      expect(() => validateRange(sql, range)).toThrow('INVALID_RANGE');
    }
  });
});
