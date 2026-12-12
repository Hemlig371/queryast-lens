import { describe, expect, it } from 'vitest';
import { createMcpQueries, type QueryObservation } from '../../src/mcp/queryState';
import { createRunTracker } from '../../src/utils/queryRun';

describe('MCP result retention', () => {
  it('evicts old results at the documented bound and releases their payload references', async () => {
    const queries = createMcpQueries();
    const tracker = createRunTracker();
    const signal = new AbortController().signal;
    const run = async (value: number) => {
      const rows = [{ value }];
      const started = queries.start(async observer => {
        const handle = tracker.begin('tab');
        observer.start(handle);
        observer.update({ results: rows, columns: ['value'], colTypes: { value: 'INTEGER' } });
        handle.finish();
      });
      const entry = queries.get(started.query_id);
      await entry.wait(100, signal);
      expect(entry.snapshot(true).payload?.duckDbResults).toBe(rows);
      return { id: started.query_id, entry, rows };
    };

    const oldest = await run(0);
    const entries = [oldest];
    for (let i = 1; i < 16; i++) entries.push(await run(i));
    expect(queries.get(oldest.id).snapshot(true).payload?.duckDbResults).toEqual([{ value: 0 }]);
    const seventeenth = await run(16);
    expect(() => queries.get(oldest.id)).toThrow('QUERY_NOT_FOUND');
    expect(oldest.entry.snapshot(true).payload?.duckDbResults).toBeNull();
    expect(oldest.entry.snapshot(true).payload?.resultColumns).toBeNull();
    expect(oldest.entry.snapshot(true).payload?.resultColumnTypes).toEqual({});
    // Eviction must not mutate the existing Lens table's data.
    expect(oldest.rows).toEqual([{ value: 0 }]);
    expect(queries.get(seventeenth.id).snapshot(true).payload?.duckDbResults).toEqual([{ value: 16 }]);

    queries.clear();
    for (const { id, entry, rows } of [...entries, seventeenth]) {
      expect(() => queries.get(id)).toThrow('QUERY_NOT_FOUND');
      expect(entry.snapshot(true).payload?.duckDbResults).toBeNull();
      expect(rows).toHaveLength(1);
    }
    expect(tracker.outstandingCount()).toBe(0);
  });

  it('does not repopulate a disposed payload when an already running SQL finishes after MCP stops', async () => {
    const queries = createMcpQueries();
    const tracker = createRunTracker();
    let observer!: QueryObservation;
    let complete!: () => void;
    const completion = new Promise<void>(resolve => { complete = resolve; });
    const started = queries.start(async observation => {
      observer = observation;
      const run = tracker.begin('tab');
      observer.start(run);
      try { await completion; } finally { run.finish(); }
    });
    const entry = queries.get(started.query_id);
    queries.clear();
    expect(entry.run?.signal.aborted).toBe(false);
    observer.update({ results: [{ late: 1 }], columns: ['late'], colTypes: { late: 'INTEGER' } });
    complete();
    await entry.wait(100, new AbortController().signal);
    expect(entry.snapshot(true).payload?.duckDbResults).toBeNull();
    expect(entry.snapshot(true).payload?.resultColumns).toBeNull();
    expect(tracker.outstandingCount()).toBe(0);
  });
});
